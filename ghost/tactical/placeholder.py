"""Fill an analysis JSON with crude placeholder predictions so the UI can be built before the
models exist. NOT a model: alive/HP difference for win odds, real future movement for ghosts.
Marks the file with "placeholder": true. Replaced by ghost.tactical.predict once models are trained.
"""

import json
import math
import sys

m = json.load(open(sys.argv[1]))
for r in m["rounds"]:
    n = len(r["frames"]["time"])
    ids = list(r["players"])
    win = []
    for i in range(n):
        ct = [p for p in ids if r["sides"][p] == "CT" and r["players"][p]["alive"][i]]
        t = [p for p in ids if r["sides"][p] == "T" and r["players"][p]["alive"][i]]
        hp = sum(r["players"][p]["hp"][i] for p in ct) - sum(r["players"][p]["hp"][i] for p in t)
        win.append(round(1 / (1 + math.exp(-(0.9 * (len(ct) - len(t)) + 0.006 * hp))), 3))
    ghost = {}
    for p in ids:
        s = r["players"][p]
        ghost[p] = [[round(s["x"][min(n - 1, i + 12)] - s["x"][i], 1), round(s["y"][min(n - 1, i + 12)] - s["y"][i], 1)] for i in range(n)]
    r["pred"] = {"win_ct": win, "ghost": ghost}
m["placeholder"] = True
json.dump(m, open(sys.argv[2], "w"), separators=(",", ":"))
print("ok")
