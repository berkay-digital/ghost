"""Find kills in held-out matches where GHOST called the shot and the flick, and report honest totals.

Usage: python -m ghost.highlights --data data/eval_test --preds runs/v1/eval/preds --events data/meta/events -o runs/v1/highlights.json
`--data` holds <key>/labels.npz and <key>/meta.json for each test clip.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ghost import spec

THRESH = 0.5
QUIET = 13  # source frames without firing before an onset (~0.4 s)


def nz(x, default=0):
    """Plain Python value for a pandas cell that may be NA/None/NaN."""
    try:
        return default if pd.isna(x) else x
    except (TypeError, ValueError):
        return x


def onsets(fire: np.ndarray) -> np.ndarray:
    idx = []
    last = -10_000
    for i in np.flatnonzero(fire):
        if i - last > QUIET:
            idx.append(i)
        last = i
    return np.array(idx, int)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--preds", required=True)
    ap.add_argument("--events", required=True)
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args()

    cands = []
    all_onsets = []  # every shot onset (not only kills): called?, lead
    kill_onsets = []
    ev_cache: dict[str, pd.DataFrame] = {}
    for pf in sorted(Path(args.preds).glob("*.npz")):
        key = pf.stem
        d = Path(args.data) / key
        if not (d / "labels.npz").exists():
            continue
        meta = json.loads((d / "meta.json").read_text())
        lab = dict(np.load(d / "labels.npz"))
        pr = dict(np.load(pf))
        P = pr["fire_p"][:, 1].astype(np.float32)  # 500 ms horizon
        aim = pr["mouse_deg"].astype(np.float32)  # [n, H, 2]
        fire = (lab["buttons"].astype(int) >> spec.FIRE_BIT) & 1
        yaw, pitch = lab["yaw"].astype(np.float64), lab["pitch"].astype(np.float64)
        n32 = len(fire)

        def called(onset: int) -> tuple[bool, float]:
            j = onset // spec.STEP - 1
            if j < 0 or j >= len(P) or P[j] < THRESH:
                return False, 0.0
            k = j
            while k > 0 and P[k - 1] >= THRESH:
                k -= 1
            return True, onset / spec.SRC_FPS - k * spec.STEP / spec.SRC_FPS

        for o in onsets(fire):
            c, lead = called(int(o))
            all_onsets.append((c, lead))

        mid = meta["match_id"]
        if mid not in ev_cache:
            ev_cache[mid] = pd.read_parquet(Path(args.events) / f"{mid}.parquet")
        ev = ev_cache[mid]
        pid, rnd, f0 = meta["player_id"], meta["round_idx"], meta["frame0_tick"]
        mask = (ev.event == "player_death") & (ev.round_idx == rnd) & (ev.attacker_id == pid) & (ev.player_id != pid)
        kills = ev[mask.fillna(False).astype(bool)]
        ons = onsets(fire)
        for r in kills.itertuples():
            fk = int((r.tick - f0) // meta["frame_tick_stride"])
            if fk < 0 or fk >= n32:
                continue
            prior = ons[ons <= fk]
            if not len(prior):
                continue
            o = int(prior[-1])
            if fk - o > 3 * spec.SRC_FPS:  # kill long after the onset (nade, spray tail)
                continue
            c, lead = called(o)
            kill_onsets.append((c, lead))
            # Aim: 250 ms before the shot, where did GHOST say the crosshair would go?
            j0 = o // spec.STEP - 4
            if j0 < 0 or j0 >= len(aim):
                continue
            s = j0 * spec.STEP
            t = min(s + 4 * spec.STEP, n32 - 1)
            true = np.array([spec.wrap180(yaw[t] - yaw[s]), pitch[t] - pitch[s]])
            pred = aim[j0, 2]
            flick = float(np.hypot(*true))
            err = float(np.hypot(*(pred - true)))
            headshot = bool(nz(r.headshot, False))
            score = (2.0 if c and 0.1 <= lead <= 0.8 else 0.0) + (1.5 if headshot else 0.0)
            if flick > 4:
                score += 2.0 * max(0.0, 1 - err / flick) + min(flick, 30) / 30
            cands.append({
                "key": key, "map": meta["map"], "match": mid, "round": rnd, "player": pid,
                "kill_t": fk / spec.SRC_FPS, "onset_t": o / spec.SRC_FPS, "clip_len": n32 / spec.SRC_FPS,
                "called": c, "lead_ms": round(lead * 1000), "headshot": headshot, "weapon": int(nz(r.weapon_id)),
                "flick_deg": round(flick, 1), "aim_err_deg": round(err, 1), "pred_250": np.round(pred, 1).tolist(),
                "true_250": np.round(true, 1).tolist(), "score": round(score, 2),
            })

    def summary(xs):
        c = [x for x in xs if x[0]]
        leads = [x[1] for x in c]
        return {"n": len(xs), "called": len(c), "called_frac": len(c) / max(1, len(xs)),
                "median_lead_ms": float(np.median(leads) * 1000) if leads else None}

    cands.sort(key=lambda x: -x["score"])
    res = {"all_shot_onsets": summary(all_onsets), "kill_shot_onsets": summary(kill_onsets), "candidates": cands}
    Path(args.out).write_text(json.dumps(res, indent=1))
    print(json.dumps({k: v for k, v in res.items() if k != "candidates"}, indent=1))
    for c in cands[:25]:
        print(c)


if __name__ == "__main__":
    main()
