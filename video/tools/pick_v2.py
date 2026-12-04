"""Find moments where GHOST v2 anticipated from the screen: a flick called from a still crosshair,
then the shot called early, then a kill.

Usage: python video/tools/pick_v2.py RESULTS_DIR EVENTS_DIR [--top 25]
RESULTS_DIR has eval/preds/<key>.npz and raw/test/<key>/{labels.npz,meta.json}.
"""

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ghost import spec
from ghost.highlights import nz

ap = argparse.ArgumentParser()
ap.add_argument("results")
ap.add_argument("events")
ap.add_argument("--top", type=int, default=25)
ap.add_argument("-o", "--out", default=None)
args = ap.parse_args()

res = Path(args.results)
H250 = spec.HORIZONS.index(4)
cands = []
ev_cache = {}
for pf in sorted((res / "runs/v2/eval/preds").glob("*.npz")):
    key = pf.stem
    d = res / "raw/test" / key
    if not (d / "labels.npz").exists():
        continue
    meta = json.loads((d / "meta.json").read_text())
    st = spec.build_steps(dict(np.load(d / "labels.npz")))
    pr = dict(np.load(pf))
    n = min(len(pr["fire_p"]), len(st["feats"]))
    aim = pr["mouse_deg"][:n, H250, 0].astype(float)
    true = st["delta_deg"][H250, :n, 0]
    valid = st["delta_valid"][H250, :n]
    calm = np.abs(st["prev_delta"][:n, 0]) < 1.0
    onset = pr["onset_p"][:n, 1].astype(float) if "onset_p" in pr else pr["fire_p"][:n, 1].astype(float)
    fire_now = st["prev_keys"][:n, spec.KEYS.index("fire")] > 0.5

    # Flicks called from a still crosshair.
    flick_steps = [j for j in range(n) if valid[j] and calm[j] and abs(true[j]) >= 10 and abs(aim[j]) >= 8
                   and np.sign(aim[j]) == np.sign(true[j]) and abs(aim[j]) >= 0.5 * abs(true[j])]
    # Shot onsets and how early the onset head called them.
    shots = []
    for j in range(1, n):
        if fire_now[j] and not fire_now[j - 1] and st["onset_valid"][0, j - 1]:
            k = j - 1
            if onset[k] < 0.5:
                shots.append((j, 0.0))
                continue
            while k > 0 and onset[k - 1] >= 0.5:
                k -= 1
            shots.append((j, (j - k) / spec.STEP_FPS))

    mid = meta["match_id"]
    if mid not in ev_cache:
        ev_cache[mid] = pd.read_parquet(Path(args.events) / f"{mid}.parquet")
    ev = ev_cache[mid]
    pid, rnd, f0 = meta["player_id"], meta["round_idx"], meta["frame0_tick"]
    mask = (ev.event == "player_death") & (ev.round_idx == rnd) & (ev.attacker_id == pid) & (ev.player_id != pid)
    kills = [((int(r.tick) - f0) / meta["frame_tick_stride"] / spec.STEP, bool(nz(r.headshot, False)))
             for r in ev[mask.fillna(False).astype(bool)].itertuples()]

    for kj, hs in kills:
        prior = [(j, lead) for j, lead in shots if 0 <= kj - j <= 2 * spec.STEP_FPS]
        if not prior:
            continue
        sj, lead = prior[-1]
        flicks = [j for j in flick_steps if 0 <= sj - j <= spec.STEP_FPS]  # flick call within 1 s before the shot
        if not flicks or lead < 0.25:
            continue
        fj = flicks[-1]
        err = abs(aim[fj] - true[fj])
        score = min(lead, 0.8) * 3 + (1 - err / abs(true[fj])) * 2 + min(abs(true[fj]), 40) / 40 + (1.0 if hs else 0)
        cands.append({"key": key, "map": meta["map"], "side": meta["team_side"], "player": pid, "round": rnd,
                      "flick_t": fj / spec.STEP_FPS, "flick_pred": round(aim[fj], 1), "flick_true": round(float(true[fj]), 1),
                      "shot_t": sj / spec.STEP_FPS, "shot_lead_ms": round(lead * 1000), "kill_t": kj / spec.STEP_FPS,
                      "headshot": hs, "weapon": int(st["weapon"][int(min(sj, n - 1))]), "clip_len": n / spec.STEP_FPS,
                      "score": round(score, 2)})

cands.sort(key=lambda c: -c["score"])
print(len(cands), "candidates")
for c in cands[: args.top]:
    print(f"{c['key']:30s} {c['map']:11s} {c['side']:2s} w={c['weapon']:3d} flick@{c['flick_t']:6.2f} "
          f"pred {c['flick_pred']:6.1f} true {c['flick_true']:6.1f}  shot@{c['shot_t']:6.2f} lead {c['shot_lead_ms']:4d}ms "
          f"kill@{c['kill_t']:6.2f} hs={c['headshot']} score={c['score']}")
if args.out:
    Path(args.out).write_text(json.dumps(cands, indent=1))
