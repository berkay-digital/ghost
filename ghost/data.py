"""Training data: random 2-second windows cut from clips decoded on the fly.

Each data-loader worker keeps a small pool of fully decoded clips, cuts random
windows from them, and swaps a clip out once it has served its share. The
DataLoader yields single windows; `Batcher` shuffles them across workers into
batches, so one batch mixes many clips.
"""

from __future__ import annotations

import functools
import random
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import IterableDataset, get_worker_info

from ghost import spec
from ghost.rawdata import decode_clip

STEP_KEYS = ["feats", "weapon", "prev_delta", "prev_keys", "delta_bins", "delta_deg", "delta_valid",
             "keys", "keys_valid", "fire_within", "fire_valid", "onset", "onset_valid", "alive"]
# Arrays shaped [horizon, time, ...]; everything else is [time, ...].
HORIZON_KEYS = {"delta_bins", "delta_deg", "delta_valid", "fire_within", "fire_valid", "onset", "onset_valid"}


def clip_steps(d: Path) -> int:
    with np.load(d / "labels.npz") as z:
        return (len(z["yaw"]) + spec.STEP - 1) // spec.STEP


def list_clips(root: Path | str, split: str, known: dict | None = None) -> list[tuple[Path, int]]:
    """(clip_dir, n_steps) for every unpacked clip in a split. `known` caches step counts."""
    known = {} if known is None else known
    split_dir = Path(root) / split
    if split_dir.exists():
        for d in split_dir.iterdir():
            if d.name.startswith(".") or d in known or not (d / "labels.npz").exists():
                continue
            try:
                known[d] = clip_steps(d)
            except Exception:  # noqa: BLE001 - half-written file; next scan picks it up
                continue
    return sorted(known.items())


@functools.lru_cache(maxsize=16)
def load_steps(clip_dir: str) -> tuple[dict, int]:
    lab = dict(np.load(Path(clip_dir) / "labels.npz"))
    return spec.build_steps(lab), int(lab["map"])


def slice_steps(st: dict, start: int, length: int) -> dict:
    """Cut a window out of build_steps output, zero-padding past the clip end (padding is masked)."""
    item = {}
    for k in STEP_KEYS:
        x = st[k]
        axis = 1 if k in HORIZON_KEYS else 0
        x = x[:, start:start + length] if axis else x[start:start + length]
        short = length - x.shape[axis]
        if short:
            pad = [(0, 0)] * x.ndim
            pad[axis] = (0, short)
            x = np.pad(x, pad)
        item[k] = x
    return item


def slice_frames(x: np.ndarray, start: int, length: int) -> np.ndarray:
    w = x[start:start + length]
    if len(w) < length:  # clip ended: repeat the last frame, targets there are masked
        w = np.concatenate([w, np.repeat(w[-1:], length - len(w), 0)])
    return w


SEGMENT = {"v1": 1024, "v2": 768}  # model steps kept per loaded clip (~190 / ~250 MB decoded)


class LoadedClip:
    """A random segment of one clip, decoded. Long rounds are cut to SEGMENT steps to bound memory."""

    def __init__(self, d: Path, length: int, rng: np.random.Generator, view: str = "v1"):
        self.d = d
        self.st, self.map = load_steps(str(d))
        total = len(self.st["feats"])
        seg = SEGMENT[view]
        self.s0 = int(rng.integers(0, total - seg + 1)) if total > seg else 0
        self.full, self.fov = decode_clip(d / "rgb.mp4", self.s0, seg, view=view)
        self.n = min(len(self.full), len(self.fov), total - self.s0)
        # Event steps (shot onsets, flicks from calm) inside this segment, for biased sampling.
        ev = np.flatnonzero(self.st["event"][self.s0:self.s0 + self.n])
        self.events = ev[ev >= length // 4]
        # Serve about three times as many windows as fit end to end, then swap the clip out.
        self.budget = max(4, 3 * self.n // length)

    def window(self, rng: np.random.Generator, length: int, event_bias: float = 0.0) -> dict:
        if len(self.events) and rng.random() < event_bias:
            # Put the event in the second half of the window, so the model has seen the lead-up.
            e = int(self.events[rng.integers(len(self.events))])
            rel = max(0, e - int(rng.integers(length // 2, length - 2)))
        else:
            rel = int(rng.integers(0, max(1, self.n - length // 2)))
        item = slice_steps(self.st, self.s0 + rel, length)
        item["full"] = slice_frames(self.full, rel, length)
        item["fov"] = slice_frames(self.fov, rel, length)
        item["map"] = np.int64(self.map)
        self.budget -= 1
        return item


class ClipPoolDataset(IterableDataset):
    def __init__(self, root: str, split: str, length: int = 32, pool: int = 3, rescan_s: float = 120, seed: int = 0,
                 view: str = "v1", event_bias: float = 0.0):
        self.root, self.split, self.length, self.pool, self.rescan_s, self.seed = root, split, length, pool, rescan_s, seed
        self.view, self.event_bias = view, event_bias

    def __iter__(self):
        info = get_worker_info()
        wid = info.id if info else 0
        rng = np.random.default_rng(self.seed * 1000 + wid + random.randrange(1 << 30))
        known: dict = {}
        state = {"clips": [], "scan": 0.0}
        load_rng = np.random.default_rng(int(rng.integers(1 << 62)))  # used only by the loader thread

        def pick() -> Path | None:
            if time.time() - state["scan"] > self.rescan_s or not state["clips"]:
                state["clips"] = [c for c in list_clips(self.root, self.split, known) if c[1] >= self.length // 2]
                state["scan"] = time.time()
            clips = state["clips"]
            if not clips:
                return None
            w = np.array([n for _, n in clips], np.float64)
            return clips[load_rng.choice(len(clips), p=w / w.sum())][0]

        def load() -> LoadedClip | None:
            d = pick()
            if d is None:
                time.sleep(5)
                return None
            try:
                return LoadedClip(d, self.length, load_rng, self.view)
            except Exception as e:  # noqa: BLE001 - a broken clip should not stop training
                print(f"skip {d.name}: {e!r}", flush=True)
                known.pop(d, None)
                state["clips"] = [c for c in state["clips"] if c[0] != d]
                return None

        # Decode the next clip in a background thread (PyAV and swscale release the GIL),
        # so this worker keeps serving windows from its pool instead of stalling.
        ex = ThreadPoolExecutor(1)
        pool: list[LoadedClip] = []
        nxt = None
        while True:
            # Start decoding the next clip early: when the pool is short or a clip is nearly used up.
            if nxt is None and (len(pool) < self.pool or any(c.budget <= 4 for c in pool)):
                nxt = ex.submit(load)
            # Take it when ready; only block when there is nothing to serve.
            if nxt is not None and (nxt.done() or not pool):
                c = nxt.result()
                nxt = None
                if c is not None:
                    pool.append(c)
                if not pool:
                    continue
            i = int(rng.integers(len(pool)))
            # Own copies as tensors: they travel to the trainer through shared memory, not a pipe.
            # (Sharing a view would move the whole decoded clip into shared memory.)
            w = pool[i].window(rng, self.length, self.event_bias)
            yield {k: torch.from_numpy(np.array(v, copy=True)) for k, v in w.items()}
            if pool[i].budget <= 0:
                pool.pop(i)


class Batcher:
    """Shuffle single windows from a DataLoader(batch_size=None) into batches."""

    def __init__(self, loader, batch: int, buffer: int = 256, seed: int = 0):
        self.it = iter(loader)
        self.batch, self.buffer = batch, buffer
        self.rng = random.Random(seed)
        self.buf: list = []

    def __iter__(self):
        return self

    def __next__(self) -> dict:
        while len(self.buf) < self.buffer:
            self.buf.append(next(self.it))
        out = []
        for _ in range(self.batch):
            j = self.rng.randrange(len(self.buf))
            self.buf[j], self.buf[-1] = self.buf[-1], self.buf[j]
            out.append(self.buf.pop())
        return collate(out)


def collate(batch: list[dict]) -> dict:
    out = {}
    for k in batch[0]:
        v = [b[k] for b in batch]
        if isinstance(v[0], torch.Tensor):
            out[k] = torch.stack(v)
        elif isinstance(v[0], np.ndarray):
            out[k] = torch.from_numpy(np.stack(v))
        else:
            out[k] = torch.tensor(np.array(v))
    return out
