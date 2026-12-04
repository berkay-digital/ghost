"""Raw shards without preprocessing: download, unpack, and decode clips on the fly.

A clip directory holds rgb.mp4 (original 720p/32 fps), labels.npz and meta.json.
`decode_clip` turns rgb.mp4 into the model's two 16 fps views:
  full  256x144, the whole screen
  fov   160x160, the centre 320x320 of the 720p frame at half size

Usage (download): python -m ghost.rawdata --plan plan.json --split train --count 60 --out /content/raw
"""

from __future__ import annotations

import argparse
import io
import json
import random
import shutil
import tarfile
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import av
import numpy as np

from ghost import spec

REPO = "ArnieRamesh/CounterStrike-Dataset"
KEEP = {"rgb.mp4", "actions.npy", "states.npy", "metadata.json"}


def _fov_from_yuv(f, src: int = spec.FOV_SRC, size: int = spec.FOV_SIZE) -> np.ndarray:
    """Centre `src` square of a yuv420p frame at `size` pixels (src/size = 2 or 1), as RGB
    (BT.601 limited range). Working on the planes directly avoids converting the whole 720p frame."""
    H, W = f.height, f.width
    a = f.to_ndarray(format="yuv420p")
    Y = a[:H]
    U = a[H:H + H // 4].reshape(H // 2, W // 2)
    V = a[H + H // 4:].reshape(H // 2, W // 2)
    r = src // 2
    cy, cx = H // 2, W // 2
    n = size
    yc = Y[cy - r:cy + r, cx - r:cx + r]
    u = U[(cy - r) // 2:(cy + r) // 2, (cx - r) // 2:(cx + r) // 2].astype(np.float32) - 128.0
    v = V[(cy - r) // 2:(cy + r) // 2, (cx - r) // 2:(cx + r) // 2].astype(np.float32) - 128.0
    if src == 2 * size:
        y = yc.reshape(n, 2, n, 2).mean((1, 3), dtype=np.float32)
    elif src == size:  # native resolution: chroma is half-size, repeat it up
        y = yc.astype(np.float32)
        u = u.repeat(2, 0).repeat(2, 1)
        v = v.repeat(2, 0).repeat(2, 1)
    else:
        raise ValueError(f"unsupported fov scale {src} -> {size}")
    yy = (y - 16.0) * 1.164
    rgb = np.stack([yy + 1.596 * v, yy - 0.392 * u - 0.813 * v, yy + 2.017 * u], -1)
    return np.clip(rgb, 0, 255).astype(np.uint8)


def decode_clip(path: Path | str, start: int = 0, max_steps: int | None = None,
                view: str = "v1") -> tuple[np.ndarray, np.ndarray]:
    """Decode a 32 fps clip into 16 fps (full, fov) uint8 arrays.

    `start`/`max_steps` keep only model steps [start, start + max_steps); earlier frames
    are decoded but not converted, which bounds memory for long rounds.
    Single-threaded on purpose: data-loader workers already run in parallel, and
    FFmpeg's frame threads roughly double the CPU cost per clip."""
    cfg = spec.VIEWS[view]
    w, h = cfg["full"]
    fsrc, fsize = cfg["fov_src"], cfg["fov"]
    first, last = start * spec.STEP, None if max_steps is None else (start + max_steps) * spec.STEP
    with av.open(str(path)) as c:
        s = c.streams.video[0]
        # Fill one preallocated array per view: no per-frame lists and no stacking copy,
        # which keeps peak memory at the final size and limits heap fragmentation.
        total = (s.frames + spec.STEP - 1) // spec.STEP if s.frames else 0
        cap = max(0, total - start) if max_steps is None else max(0, min(max_steps, total - start))
        cap = cap or (max_steps or 8192)
        full = np.empty((cap, h, w, 3), np.uint8)
        fov = np.empty((cap, fsize, fsize, 3), np.uint8)
        k = 0
        for i, f in enumerate(c.decode(s)):
            if last is not None and i >= last:
                break
            if i < first or i % spec.STEP:
                continue
            if k == cap:  # container under-reported its frame count
                full = np.concatenate([full, np.empty_like(full[:256])])
                fov = np.concatenate([fov, np.empty_like(fov[:256])])
                cap += 256
            full[k] = f.to_ndarray(width=w, height=h, format="rgb24", interpolation="AREA")
            fov[k] = _fov_from_yuv(f, fsrc, fsize)
            k += 1
    return full[:k].copy() if k < cap // 2 else full[:k], fov[:k].copy() if k < cap // 2 else fov[:k]


def unpack_shard(tar_path: Path, split_dir: Path) -> int:
    """Unpack the members we need into one directory per clip; returns clip count."""
    parts: dict[str, dict] = {}
    n = 0
    with tarfile.open(tar_path) as tf:
        for m in tf:
            if not m.isfile():
                continue
            key, _, kind = m.name.partition(".")
            if kind not in KEEP:
                continue
            d = split_dir / f".{key}.tmp"
            d.mkdir(parents=True, exist_ok=True)
            p = parts.setdefault(key, {})
            if kind == "rgb.mp4":
                with tf.extractfile(m) as f, open(d / "rgb.mp4", "wb") as g:
                    shutil.copyfileobj(f, g, 1 << 22)
                p["rgb"] = True
            else:
                p[kind] = tf.extractfile(m).read()
            if {"rgb", "actions.npy", "states.npy", "metadata.json"} <= p.keys():
                meta = json.loads(p["metadata.json"])
                a = np.load(io.BytesIO(p["actions.npy"]), allow_pickle=False)
                s = np.load(io.BytesIO(p["states.npy"]), allow_pickle=False)
                np.savez(d / "labels.npz", **spec.labels_from_clip(a, s, meta))
                (d / "meta.json").write_text(json.dumps(meta))
                np.save(d / "states.npy", s)
                dst = split_dir / key
                shutil.rmtree(dst, ignore_errors=True)
                d.rename(dst)
                del parts[key]
                n += 1
    for key in parts:
        shutil.rmtree(split_dir / f".{key}.tmp", ignore_errors=True)
    return n


def fetch(file: str, split_dir: Path, cache: Path) -> int:
    from huggingface_hub import hf_hub_download

    for attempt in range(5):
        try:
            tar = Path(hf_hub_download(REPO, file, repo_type="dataset", local_dir=cache))
            break
        except Exception as e:  # noqa: BLE001
            print(f"retry {attempt + 1} {file}: {e!r}", flush=True)
            time.sleep(10 * (attempt + 1))
    else:
        return 0
    try:
        return unpack_shard(tar, split_dir)
    finally:
        tar.unlink(missing_ok=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--split", required=True)
    ap.add_argument("--count", type=int, default=0, help="random subset of this many shards (0 = all)")
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--out", required=True)
    ap.add_argument("--parallel", type=int, default=3)
    args = ap.parse_args()

    plan = [p for p in json.loads(Path(args.plan).read_text()) if p["split"] == args.split]
    random.Random(args.seed if args.seed is not None else time.time_ns()).shuffle(plan)
    if args.count:
        plan = plan[: args.count]
    split_dir = Path(args.out) / args.split
    split_dir.mkdir(parents=True, exist_ok=True)
    cache = Path(tempfile.mkdtemp(prefix="shards-", dir=args.out))
    done = 0
    with ThreadPoolExecutor(args.parallel) as ex:
        for p, n in zip(plan, ex.map(lambda p: fetch(p["file"], split_dir, cache), plan)):
            done += 1
            print(f"[{done}/{len(plan)}] {p['file']} clips={n}", flush=True)
    shutil.rmtree(cache, ignore_errors=True)
    print("done", flush=True)


if __name__ == "__main__":
    main()
