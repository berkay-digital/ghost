"""Measure training-loader throughput (windows/s) on this machine.

Usage: python colab/bench_loader.py DATA_ROOT WORKERS [SECONDS]
"""

import sys
import time

from torch.utils.data import DataLoader

from ghost.data import Batcher, ClipPoolDataset
from ghost.train import keep_items

root, workers = sys.argv[1], int(sys.argv[2])
secs = float(sys.argv[3]) if len(sys.argv) > 3 else 90
dl = DataLoader(ClipPoolDataset(root, "train", 32, pool=3), batch_size=None, num_workers=workers,
                collate_fn=keep_items, persistent_workers=True, prefetch_factor=8, in_order=False)
b = Batcher(dl, 32, buffer=256)
t0 = time.time()
next(b)
print(f"first batch after {time.time() - t0:.1f}s", flush=True)
t1 = time.time()
n = 0
while time.time() - t1 < secs:
    next(b)
    n += 32
print(f"steady: {n / (time.time() - t1):.1f} windows/s with {workers} workers", flush=True)
