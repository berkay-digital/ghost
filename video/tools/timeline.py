"""Text timeline of a clip around a moment: fire probability, actual firing, predicted vs real aim.

Usage: python video/tools/timeline.py CLIP_DIR PREDS_NPZ FROM_S TO_S
"""

import sys
from pathlib import Path

import numpy as np

from ghost import spec

d, pf = Path(sys.argv[1]), sys.argv[2]
t0, t1 = float(sys.argv[3]), float(sys.argv[4])
lab = dict(np.load(d / "labels.npz"))
pr = dict(np.load(pf))
fire = (lab["buttons"].astype(int) >> spec.FIRE_BIT) & 1
yaw, pitch = lab["yaw"].astype(float), lab["pitch"].astype(float)
for j in range(int(t0 * 16), int(t1 * 16), 2):
    s = j * 2
    t = s + 8
    if t >= len(yaw):
        break
    true = (spec.wrap180(yaw[t] - yaw[s]), pitch[t] - pitch[s])
    p = pr["fire_p"][j].astype(float)
    a = pr["mouse_deg"][j, 2].astype(float)
    firing = "FIRE" if fire[s:s + 2].any() else "    "
    bar = "#" * int(p[1] * 20)
    print(f"{j / 16:6.2f}s {firing} p250={p[0]:.2f} p500={p[1]:.2f} {bar:20s} aim250 pred=({a[0]:6.1f},{a[1]:5.1f}) true=({true[0]:6.1f},{true[1]:5.1f})")
