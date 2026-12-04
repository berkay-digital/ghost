"""Train GHOST from raw clip directories (decoded on the fly).

Usage: python -m ghost.train --data /content/raw --out /content/runs/v1 --steps 12000 [--resume]
New clips that land in <data>/train while training runs are picked up automatically.
Checkpoints are written atomically so another process can copy them at any time.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader

from ghost.data import Batcher, ClipPoolDataset, list_clips, load_steps
from ghost.model import bin_weights, build_model, count_params, losses, losses_v2, lr_at


def keep_items(x):
    return x


def mem_available_gb() -> float:
    try:
        for line in open("/proc/meminfo"):
            if line.startswith("MemAvailable:"):
                return round(int(line.split()[1]) / 1e6, 1)
    except OSError:
        pass
    return -1.0


def to_device(batch: dict, device: str) -> dict:
    return {k: v.to(device, non_blocking=True) for k, v in batch.items()}


def save_atomic(obj, path: Path) -> None:
    tmp = path.with_suffix(".tmp")
    torch.save(obj, tmp)
    os.replace(tmp, path)


@torch.no_grad()
def quick_eval(model, batches, device, n_batches, loss_fn) -> dict:
    model.eval()
    sums: dict[str, float] = {}
    fire_hits = fire_pos = fire_pred = 0.0
    on_hits = on_pos = on_pred = 0.0
    aim_err = aim_n = 0.0
    for _ in range(n_batches):
        batch = to_device(next(batches), device)
        with torch.autocast("cuda", dtype=torch.bfloat16, enabled=device == "cuda"):
            out = model(batch)
        for k, v in loss_fn(out, batch).items():
            sums[k] = sums.get(k, 0.0) + float(v)
        if "onset" in out:
            ov = batch["onset_valid"][:, 1].bool()
            op = out["onset"][..., 1].float().sigmoid() > 0.5
            ot = batch["onset"][:, 1] > 0.5
            on_hits += float((op & ot & ov).sum())
            on_pos += float((ot & ov).sum())
            on_pred += float((op & ov).sum())
        fv = batch["fire_valid"][:, 1].bool()
        fp = out["fire"][..., 1].float().sigmoid() > 0.5
        ft = batch["fire_within"][:, 1] > 0.5
        fire_hits += float((fp & ft & fv).sum())
        fire_pos += float((ft & fv).sum())
        fire_pred += float((fp & fv).sum())
        exp = model.expected_delta(out["mouse"][:, :, -1])  # 500 ms horizon, [B,T,2]
        true = batch["delta_deg"][:, -1]
        dv = batch["delta_valid"][:, -1].bool()
        aim_err += float((exp - true).abs().sum(-1)[dv].sum())
        aim_n += float(dv.sum())
    model.train()
    res = {f"val_{k}": v / n_batches for k, v in sums.items()}
    res["val_fire500_recall"] = fire_hits / max(1, fire_pos)
    res["val_fire500_precision"] = fire_hits / max(1, fire_pred)
    res["val_aim500_l1_deg"] = aim_err / max(1, aim_n)
    if on_pos:
        res["val_onset500_recall"] = on_hits / on_pos
        res["val_onset500_precision"] = on_hits / max(1, on_pred)
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--steps", type=int, default=12000)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--ctx", type=int, default=32)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--backbone-lr-mult", type=float, default=0.3)
    ap.add_argument("--workers", type=int, default=10)
    ap.add_argument("--val-workers", type=int, default=1)
    ap.add_argument("--pool", type=int, default=3, help="decoded clips held per worker")
    ap.add_argument("--eval-every", type=int, default=500)
    ap.add_argument("--eval-batches", type=int, default=20)
    ap.add_argument("--prev-drop", type=float, default=0.3, help="chance to hide the previous input per step")
    ap.add_argument("--backbone", default="resnet18")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--warmup", type=int, default=1000)
    ap.add_argument("--arch", default="v1", choices=["v1", "v2"])
    ap.add_argument("--event-bias", type=float, default=0.0,
                    help="share of training windows centred on shot onsets / flicks from calm")
    args = ap.parse_args()

    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    torch.backends.cudnn.benchmark = True
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "args.json").write_text(json.dumps(vars(args), indent=1))

    def loader(split, workers, seed, bias):
        ds = ClipPoolDataset(args.data, split, args.ctx, pool=args.pool, seed=seed, view=args.arch, event_bias=bias)
        dl = DataLoader(ds, batch_size=None, num_workers=workers, collate_fn=keep_items, persistent_workers=workers > 0,
                        prefetch_factor=8 if workers else None, in_order=False)
        return Batcher(dl, args.batch, buffer=256 if split == "train" else 64, seed=seed)

    train_batches = loader("train", args.workers, 1, args.event_bias)
    val_batches = loader("val", args.val_workers, 2, 0.0)  # validation stays uniformly sampled

    model = build_model(args.arch, ctx=args.ctx, backbone=args.backbone).to(device).to(memory_format=torch.channels_last)
    bin_w = None
    if args.arch == "v2":
        if args.resume and (out / "last.pt").exists():
            bin_w = torch.load(out / "last.pt", map_location="cpu").get("bin_w")
        if bin_w is None:
            sample = list_clips(args.data, "train")[:200]
            bin_w = bin_weights([load_steps(str(d))[0] for d, _ in sample])
            print(f"bin weights from {len(sample)} clips", flush=True)
        loss_fn = lambda o, b: losses_v2(o, b, bin_w)  # noqa: E731
    else:
        loss_fn = losses
    print("params", count_params(model), flush=True)
    backbone = [p for n, p in model.named_parameters() if ".net." in n]
    rest = [p for n, p in model.named_parameters() if ".net." not in n]
    opt = torch.optim.AdamW([{"params": backbone, "lr_mult": args.backbone_lr_mult},
                             {"params": rest, "lr_mult": 1.0}], lr=args.lr, weight_decay=0.05, betas=(0.9, 0.95))
    step = 0
    rewarm_from = None
    ckpt = out / "last.pt"
    if args.resume and ckpt.exists():
        state = torch.load(ckpt, map_location=device)
        model.load_state_dict(state["model"])
        step = state["step"]
        if "opt" in state:
            opt.load_state_dict(state["opt"])
        else:  # fresh optimizer moments: ramp the learning rate back up briefly
            rewarm_from = step
        print(f"resumed at step {step} (optimizer {'restored' if rewarm_from is None else 'fresh'})", flush=True)

    log = open(out / "log.jsonl", "a")
    t0 = time.time()
    seen = 0
    running: dict[str, float] = {}
    model.train()
    while step < args.steps:
        batch = to_device(next(train_batches), device)
        lr = lr_at(step, args.steps, args.warmup, args.lr)
        if rewarm_from is not None:
            lr *= min(1.0, (step - rewarm_from + 1) / 200)
        for g in opt.param_groups:
            g["lr"] = lr * g["lr_mult"]
        keep = (torch.rand(batch["feats"].shape[:2], device=device) > args.prev_drop).float()
        try:
            with torch.autocast("cuda", dtype=torch.bfloat16, enabled=device == "cuda"):
                out_ = model(batch, prev_keep=keep)
            ls = loss_fn(out_, batch)
            opt.zero_grad(set_to_none=True)
            ls["total"].backward()
        except torch.cuda.OutOfMemoryError:
            # Too big for this GPU: drop this batch and continue with smaller ones.
            del batch
            out_ = ls = None
            opt.zero_grad(set_to_none=True)
            torch.cuda.empty_cache()
            train_batches.batch = max(4, train_batches.batch - 2)
            val_batches.batch = train_batches.batch
            print(json.dumps({"step": step, "oom": True, "new_batch": train_batches.batch}), flush=True)
            continue
        gn = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        step += 1
        seen += batch["feats"].shape[0]
        for k, v in ls.items():
            running[k] = running.get(k, 0.0) + float(v.detach())
        if step % 50 == 0:
            el = time.time() - t0
            rec = {"step": step, **{k: v / 50 for k, v in running.items()}, "grad_norm": float(gn),
                   "lr": opt.param_groups[1]["lr"], "seq_per_s": seen / el, "elapsed_min": el / 60,
                   "mem_avail_gb": mem_available_gb()}
            running = {}
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            log.flush()
        if step % args.eval_every == 0 or step == args.steps:
            save_atomic({"model": model.state_dict(), "opt": opt.state_dict(), "step": step, "args": vars(args),
                         "bin_w": bin_w}, ckpt)
            save_atomic({"model": model.state_dict(), "step": step, "args": vars(args)}, out / "model.pt")
            rec = {"step": step, **quick_eval(model, val_batches, device, args.eval_batches, loss_fn)}
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            log.flush()
    save_atomic({"model": model.state_dict(), "step": step, "args": vars(args), "bin_w": bin_w}, out / "final.pt")
    print("done", flush=True)


if __name__ == "__main__":
    np.seterr(all="ignore")
    main()
