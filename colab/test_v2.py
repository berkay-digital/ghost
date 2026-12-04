"""CPU smoke test for GhostV2: decode a real clip window, forward, losses, backward."""

import sys
import time
from pathlib import Path

import numpy as np
import torch

from ghost import spec
from ghost.data import LoadedClip, collate
from ghost.model import GhostV2, bin_weights, count_params, losses_v2

d = Path(sys.argv[1])
rng = np.random.default_rng(0)
t = time.time()
c = LoadedClip(d, 32, rng, view="v2")
print(f"decoded segment {c.n} steps in {time.time() - t:.1f}s, events {len(c.events)}, full {c.full.shape}, fov {c.fov.shape}")
items = [c.window(rng, 32, event_bias=1.0) for _ in range(2)]
batch = collate([{k: torch.from_numpy(np.array(v)) for k, v in it.items()} for it in items])
m = GhostV2(pretrained=False)
print("params", count_params(m), "full grid", m.full.grid, "fov grid", m.fov.grid)
bw = bin_weights([c.st])
out = m(batch)
print({k: tuple(v.shape) for k, v in out.items()})
ls = losses_v2(out, batch, bw)
print({k: round(float(v), 3) for k, v in ls.items()})
ls["total"].backward()
print("onset positives in batch:", float(batch["onset"].sum()), "valid:", float(batch["onset_valid"].sum()))
print("bin weight range h=250ms yaw:", bw[2, 0].min().item(), bw[2, 0].max().item())
