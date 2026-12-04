"""Score a trained model on held-out matches, next to simple baselines and ablations.

Usage:
  python -m ghost.evaluate --data /content/raw --ckpt runs/v2/final.pt --split test --out runs/v2/eval \
      --ablations normal,black --save-preds [--keys KEY1,KEY2]

Ablations (each clip is decoded once and run through every ablation):
  normal           the model as trained
  hide_prev        previous mouse/keys zeroed (v1 only; v2 never sees them)
  black            every frame replaced by black: what the model gets from non-visual inputs alone
  black_hide_prev  both

Writes metrics_<ablation>.json, summary.json, and preds/<sample_key>.npz for the normal run.
"""

from __future__ import annotations

import argparse
import collections
import json
import multiprocessing as mp
import os
import time
from pathlib import Path

import numpy as np
import torch
from sklearn.metrics import average_precision_score, roc_auc_score

from ghost import spec
from ghost.data import list_clips, load_steps
from ghost.model import build_model, predict_clip
from ghost.rawdata import decode_clip


def decode_job(args):
    d, view = args
    try:
        full, fov = decode_clip(d / "rgb.mp4", view=view)
        return d, full, fov
    except Exception as e:  # noqa: BLE001
        print(f"skip {d.name}: {e!r}", flush=True)
        return d, None, None


def load_model(ckpt: str, device: str):
    state = torch.load(ckpt, map_location=device)
    a = state.get("args", {})
    arch = a.get("arch", "v1")
    model = build_model(arch, ctx=a.get("ctx", 32), backbone=a.get("backbone", "resnet18"), pretrained=False)
    model.load_state_dict(state["model"])
    return model.to(device).to(memory_format=torch.channels_last).eval(), arch


class Acc:
    """Collects per-step arrays across clips."""

    def __init__(self):
        self.d: dict[str, list] = {}

    def add(self, **kw):
        for k, v in kw.items():
            self.d.setdefault(k, []).append(np.asarray(v))

    def cat(self, k):
        return np.concatenate(self.d[k]) if k in self.d else np.zeros(0)


def _auc(t, p):
    return float(roc_auc_score(t, p)) if t.any() and not t.all() else None


def _ap(t, p):
    return float(average_precision_score(t, p)) if t.any() else None


def _pr(t, p, thr=0.5):
    hit = (p >= thr) & t
    return {"precision": float(hit.sum() / max(1, (p >= thr).sum())), "recall": float(hit.sum() / max(1, t.sum())),
            "positives": int(t.sum()), "calls": int((p >= thr).sum())}


def mouse_subset(pred, true, cv, mask) -> dict:
    if not mask.any():
        return {"n": 0}
    p, t, c = pred[mask, 0], true[mask, 0], cv[mask, 0]
    return {
        "n": int(mask.sum()),
        "dir_acc": float((np.sign(p) == np.sign(t)).mean()),
        "dir_acc_const_velocity": float((np.sign(c) == np.sign(t)).mean()),
        "l1": float(np.abs(p - t).mean()),
        "l1_zero_baseline": float(np.abs(t).mean()),
        "l1_const_velocity": float(np.abs(c - t).mean()),
        "median_abs_pred": float(np.median(np.abs(p))),
        "median_abs_true": float(np.median(np.abs(t))),
    }


def score(acc: Acc) -> dict:
    res: dict = {"keys": {}, "fire": {}, "onset": {}, "mouse": {}}
    # Keys held in the next step, against "repeat the last input".
    kv = acc.cat("keys_valid").astype(bool)
    kt, kp, kprev = acc.cat("keys_true")[kv], acc.cat("keys_p")[kv], acc.cat("keys_prev")[kv]
    for i, name in enumerate(spec.KEYS):
        t, p, b = kt[:, i] > 0.5, kp[:, i] > 0.5, kprev[:, i] > 0.5
        changed = t != b
        res["keys"][name] = {"rate": float(t.mean()), "acc": float((t == p).mean()), "acc_copy_last": float((t == b).mean()),
                             "change_steps": int(changed.sum()),
                             "change_acc": float((t == p)[changed].mean()) if changed.any() else None}

    firing_now_all = acc.cat("keys_prev")[:, spec.KEYS.index("fire")]
    for i, k in enumerate(spec.FIRE_HORIZONS):
        ms = f"{k * 1000 // spec.STEP_FPS}ms"
        fv = acc.cat(f"fire_valid{i}").astype(bool)
        ft, fp, now = acc.cat(f"fire_true{i}")[fv] > 0.5, acc.cat(f"fire_p{i}")[fv], firing_now_all[fv]
        res["fire"][ms] = {"rate": float(ft.mean()), "auroc": _auc(ft, fp), "ap": _ap(ft, fp),
                           "auroc_firing_now_baseline": _auc(ft, now)}
        # Onsets: quiet for 125 ms, then firing within the horizon. Scored with the onset head
        # when the model has one, else with the fire head on the same quiet steps.
        ov = acc.cat(f"onset_valid{i}").astype(bool)
        ot = acc.cat(f"onset_true{i}")[ov] > 0.5
        op = acc.cat(f"onset_p{i}")[ov] if f"onset_p{i}" in acc.d else acc.cat(f"fire_p{i}")[ov]
        res["onset"][ms] = {"rate": float(ot.mean()), "auroc": _auc(ot, op), "ap": _ap(ot, op), **_pr(ot, op),
                            "head": "onset" if f"onset_p{i}" in acc.d else "fire"}

    # Shot-onset events: how often was the first shot called 125 / 250 ms before it?
    ev_steps = acc.cat("shot_event")
    for lead in (2, 4):
        key = f"called_{lead * 1000 // spec.STEP_FPS}ms_before"
        res["onset"][key] = float(acc.cat(f"event_called_{lead}")[ev_steps > 0].mean()) if (ev_steps > 0).any() else None
    res["onset"]["shot_onsets"] = int((ev_steps > 0).sum())

    prev = acc.cat("prev_delta")
    for h, k in enumerate(spec.HORIZONS):
        ms = f"{k * 1000 // spec.STEP_FPS}ms"
        dv = acc.cat(f"delta_valid{h}").astype(bool)
        true, pred = acc.cat(f"delta_true{h}")[dv], acc.cat(f"delta_pred{h}")[dv]
        pbin, tbin = acc.cat(f"bin_pred{h}")[dv], spec.to_bins(true)
        cv = prev[dv] * k  # keep turning at the current speed
        big = np.abs(true[:, 0]) > 10
        calm = np.abs(prev[dv, 0]) < 1.0
        res["mouse"][ms] = {
            "l1_yaw": float(np.abs(pred[:, 0] - true[:, 0]).mean()),
            "l1_pitch": float(np.abs(pred[:, 1] - true[:, 1]).mean()),
            "l1_yaw_zero_baseline": float(np.abs(true[:, 0]).mean()),
            "l1_yaw_const_velocity_baseline": float(np.abs(cv[:, 0] - true[:, 0]).mean()),
            "bin_acc_yaw": float((pbin[:, 0] == tbin[:, 0]).mean()),
            "big_turns_all": mouse_subset(pred, true, cv, big),
            # The honest split: new flicks that start from a still crosshair vs. turns already under way.
            "big_turns_from_calm": mouse_subset(pred, true, cv, big & calm),
            "big_turns_already_turning": mouse_subset(pred, true, cv, big & ~calm),
        }
    return res


ABLATIONS = {"normal": (False, False), "hide_prev": (False, True), "black": (True, False), "black_hide_prev": (True, True)}


def add_clip(acc: Acc, st: dict, pr: dict, n: int) -> None:
    sl = slice(0, n)
    acc.add(keys_valid=st["keys_valid"][sl], keys_true=st["keys"][sl], keys_p=pr["keys_p"],
            keys_prev=st["prev_keys"][sl], prev_delta=st["prev_delta"][sl])
    for i in range(len(spec.FIRE_HORIZONS)):
        acc.add(**{f"fire_valid{i}": st["fire_valid"][i, sl], f"fire_true{i}": st["fire_within"][i, sl],
                   f"fire_p{i}": pr["fire_p"][:, i], f"onset_valid{i}": st["onset_valid"][i, sl],
                   f"onset_true{i}": st["onset"][i, sl]})
        if "onset_p" in pr:
            acc.add(**{f"onset_p{i}": pr["onset_p"][:, i]})
    # Shot onset events: the step where firing starts after 125 ms of quiet.
    fire_now = st["prev_keys"][sl, spec.KEYS.index("fire")] > 0.5
    start = fire_now & ~np.concatenate([[False], fire_now[:-1]])
    quiet_before = st["onset_valid"][0, sl]  # onset_valid needs 125 ms of quiet up to that step
    shot_event = np.zeros(n, np.int8)
    for j in np.flatnonzero(start):
        if j >= 1 and quiet_before[j - 1]:
            shot_event[j] = 1
    acc.add(shot_event=shot_event)
    score_p = pr["onset_p"][:, 0] if "onset_p" in pr else pr["fire_p"][:, 0]  # 250 ms head
    for lead in (2, 4):
        called = np.zeros(n, np.int8)
        for j in np.flatnonzero(shot_event):
            if j - lead >= 0:
                called[j] = score_p[j - lead] >= 0.5
        acc.add(**{f"event_called_{lead}": called})
    for h in range(len(spec.HORIZONS)):
        acc.add(**{f"delta_valid{h}": st["delta_valid"][h, sl], f"delta_true{h}": st["delta_deg"][h, sl],
                   f"delta_pred{h}": pr["mouse_deg"][:, h], f"bin_pred{h}": pr["mouse_p"][:, h].argmax(-1)})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--split", default="test")
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-clips", type=int, default=0)
    ap.add_argument("--keys", default="", help="comma-separated sample keys to evaluate (default: all)")
    ap.add_argument("--ablations", default="normal")
    ap.add_argument("--save-preds", action="store_true")
    ap.add_argument("--decoders", type=int, default=max(1, (os.cpu_count() or 2) - 2))
    args = ap.parse_args()

    device = "cuda" if torch.cuda.is_available() else "cpu"
    out = Path(args.out)
    (out / "preds").mkdir(parents=True, exist_ok=True)
    model, arch = load_model(args.ckpt, device)
    abls = [a for a in args.ablations.split(",") if a]
    for a in abls:
        assert a in ABLATIONS, f"unknown ablation {a}"
    clips = list_clips(args.data, args.split)
    if args.keys:
        want = set(args.keys.split(","))
        clips = [c for c in clips if c[0].name in want]
    if args.max_clips:
        clips = clips[: args.max_clips]
    accs = {a: Acc() for a in abls}
    t0 = time.time()
    pool = mp.get_context("spawn").Pool(args.decoders)

    def decoded():
        # Bounded look-ahead: long rounds decode to ~1.5 GB, so never hold more than a few.
        pending = collections.deque()
        todo = [d for d, _ in clips]
        while todo or pending:
            while todo and len(pending) < args.decoders + 1:
                pending.append(pool.apply_async(decode_job, ((todo.pop(0), arch),)))
            yield pending.popleft().get()

    for ci, (d, full, fov) in enumerate(decoded()):
        if full is None:
            continue
        st, map_idx = load_steps(str(d))
        n = min(len(st["feats"]), len(full), len(fov))
        for a in abls:
            black, hide = ABLATIONS[a]
            f, v = (np.zeros_like(full), np.zeros_like(fov)) if black else (full, fov)
            pr = predict_clip(model, st, f, v, map_idx, device=device, hide_prev=hide)
            add_clip(accs[a], st, pr, n)
            if a == "normal" and args.save_preds:
                extra = {"onset_p": pr["onset_p"].astype(np.float16)} if "onset_p" in pr else {}
                np.savez_compressed(out / "preds" / f"{d.name}.npz", mouse_deg=pr["mouse_deg"].astype(np.float16),
                                    mouse_conf=pr["mouse_p"].max(-1).astype(np.float16),
                                    keys_p=pr["keys_p"].astype(np.float16), fire_p=pr["fire_p"].astype(np.float16), **extra)
        if ci % 50 == 0:
            print(f"{ci}/{len(clips)} clips, {time.time() - t0:.0f}s", flush=True)
    pool.close()
    summary = {}
    for a, acc in accs.items():
        res = score(acc)
        res.update(clips=len(clips), steps=int(acc.cat("keys_valid").size), ablation=a, arch=arch)
        (out / f"metrics_{a}.json").write_text(json.dumps(res, indent=1))
        m250, f500, o250 = res["mouse"]["250ms"], res["fire"]["500ms"], res["onset"]["250ms"]
        summary[a] = {
            "fire500_auroc": f500["auroc"], "onset250_auroc": o250["auroc"], "onset250_ap": o250["ap"],
            "onset250_precision": o250["precision"], "onset250_recall": o250["recall"],
            "shot_called_125ms_before": res["onset"]["called_125ms_before"],
            "shot_called_250ms_before": res["onset"]["called_250ms_before"],
            "aim250_l1": m250["l1_yaw"], "aim250_l1_zero": m250["l1_yaw_zero_baseline"],
            "flick_from_calm": m250["big_turns_from_calm"], "flick_already_turning": m250["big_turns_already_turning"],
        }
    (out / "summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
