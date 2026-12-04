"""Fill an analysis dict (replay.py format) with model predictions, player impact and turning points.

  python -m ghost.tactical.predict --match <id> -o app/public/samples/<name>.json

Per round, every frame (4 Hz) gets:
  pred.win_ct          P(CT wins the round)
  pred.site            {A, B}: where the bomb goes down (before a plant; the real site after)
  pred.death / .kill   per player: P(dies / gets a kill within 5 s)
  pred.nade            per player: most likely grenade landing within 3 s {type, p, x, y} or null
  pred.ghost           per player: [dx1, dy1, dx2, dy2, dx3, dy3], expected offset 1/2/3 s ahead
Match level: stats[].impact (win % added per round), stats[].rating, turning (biggest swings), mvp.
"""

from __future__ import annotations

import argparse
import json
import pickle
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd

from ghost.tactical.dataset import GHOST_S, NADES
from ghost.tactical.features import MAPS, round_snapshots, site_centres
from ghost.tactical.insights import add_insights
from ghost.tactical.replay import build_match

NADE_NAMES = {v: k for k, v in NADES.items()}
NADE_MIN_P = 0.12  # below this the frame stores no grenade call at all (keeps files small)


class Models:
    def __init__(self, root: Path):
        self.root = root
        self.feats = json.loads((root / "features.json").read_text())
        self.b = {n: lgb.Booster(model_file=str(root / f"{n}.txt")) for n in ("win", "site", "die", "kill", "nade")}
        with open(root / "nade_knn.pkl", "rb") as f:
            self.knn = pickle.load(f)
        self.ghost: dict[str, dict[str, lgb.Booster]] = {}
        cal = root / "calibration.json"
        self.cal = json.loads(cal.read_text()) if cal.exists() else {}

    def prob(self, name: str, X: pd.DataFrame) -> np.ndarray:
        p = self.b[name].predict(X)
        c = self.cal.get(name)
        return np.interp(p, c["x"], c["y"]) if c else p

    def ghost_for(self, map_name: str) -> dict[str, lgb.Booster]:
        if map_name not in self.ghost:
            files = {f"{a}{k}": self.root / f"ghost_{map_name}_{a}{k}.txt" for k in GHOST_S for a in "xy"}
            self.ghost[map_name] = ({k: lgb.Booster(model_file=str(f)) for k, f in files.items()}
                                    if all(f.exists() for f in files.values()) else {})
        return self.ghost[map_name]


def _r(a, nd=3):
    return [round(float(v), nd) for v in a]


def predict_match(m: dict, meta: dict, models: Models) -> dict:
    sites = site_centres(meta["places"])
    G, P = round_snapshots(m, sites, every=1)
    if G.empty or P.empty:
        raise ValueError("no live player data to predict on")
    gf, pf = models.feats["global"], models.feats["player"]
    G["win"] = models.prob("win", G[gf])
    G["site_a"] = models.prob("site", G[gf])
    join = [c for c in pf if c in G.columns and c not in P.columns]
    P = P.merge(G[["round", "frame", *join]], on=["round", "frame"], how="left")
    P["die"] = models.prob("die", P[pf])
    P["kill"] = models.prob("kill", P[pf])
    nade_p = models.b["nade"].predict(P[pf])
    gb = models.ghost_for(m["map"])
    gh = {k: b.predict(P[pf]) for k, b in gb.items()}
    map_id = MAPS.index(m["map"])

    # Grenade landing spots: nearest similar throws from training matches.
    best_c = nade_p[:, 1:].argmax(1) + 1
    best_p = nade_p[np.arange(len(P)), best_c]
    land = np.full((len(P), 2), np.nan)
    q = np.column_stack([P.x, P.y, P.z, P.cyaw * 400, P.syaw * 400])
    for c in NADE_NAMES:
        sel = np.where((best_c == c) & (best_p >= NADE_MIN_P))[0]
        key = (map_id, c)
        if len(sel) and key in models.knn["knn"]:
            _, idx = models.knn["knn"][key].query(q[sel], k=5)
            land[sel] = np.median(models.knn["land"][key][idx], axis=1)

    P["nade_c"], P["nade_p"], P["nade_x"], P["nade_y"] = best_c, best_p, land[:, 0], land[:, 1]
    for k in gh:
        P[f"g{k}"] = gh[k]

    for ri, r in enumerate(m["rounds"]):
        n = len(r["frames"]["time"])
        g = G[G["round"] == ri].set_index("frame")
        frames = np.arange(n)
        if g.empty:
            continue
        win = np.interp(frames, g.index.to_numpy(), g.win.to_numpy())
        plant = next((e for e in r["events"] if e["type"] == "planted"), None)
        site_a = np.interp(frames, g.index.to_numpy(), g.site_a.to_numpy())
        if plant and plant.get("site") in ("A", "B"):
            after = np.array(r["frames"]["time"]) >= plant["t"]
            site_a[after] = 1.0 if plant["site"] == "A" else 0.0
        # The round is over once it ends: pin the curve to the result for the last frames.
        end_t = (r["end_tick"] - r["freeze_end_tick"]) / m["tickrate"]
        done = np.array(r["frames"]["time"]) >= end_t
        win[done] = 1.0 if r["winner"] == "CT" else 0.0
        pred = {"win_ct": _r(win), "site": {"A": _r(site_a), "B": _r(1 - site_a)}, "death": {}, "kill": {}, "nade": {}, "ghost": {}}
        pr = P[P["round"] == ri]
        for pid, s in pr.groupby("pid"):
            idx = s.frame.to_numpy()
            die = np.zeros(n)
            kil = np.zeros(n)
            die[idx] = s.die.to_numpy()
            kil[idx] = s.kill.to_numpy()
            pred["death"][pid] = _r(die, 2)
            pred["kill"][pid] = _r(kil, 2)
            nade = [None] * n
            for fi, c, p, x, y in zip(idx, s.nade_c, s.nade_p, s.nade_x, s.nade_y):
                if p >= NADE_MIN_P and not np.isnan(x):
                    nade[fi] = {"type": NADE_NAMES[int(c)], "p": round(float(p), 3), "x": round(float(x)), "y": round(float(y))}
            pred["nade"][pid] = nade
            if not gh:
                continue
            ghost = [None] * n
            cols = [s[f"g{a}{k}"].to_numpy() for k in GHOST_S for a in "xy"]
            for j, fi in enumerate(idx):
                ghost[fi] = [round(float(c[j])) for c in cols]
            pred["ghost"][pid] = ghost
        r["pred"] = pred
    m.pop("placeholder", None)
    impact_and_turning(m)
    add_insights(m, meta)
    display_coords(m, meta)
    return m


def display_coords(m: dict, meta: dict) -> None:
    """Maps with stacked floors (Nuke): move everything on the lower floor into its own panel of
    the floor plan (maps.py). Only for drawing; models always see real positions, so run this last."""
    lv = meta.get("levels")
    if not lv:
        return
    split, (ox, oy) = lv["split_z"], lv["offset"]
    for r in m["rounds"]:
        P = r["players"]
        times = np.array(r["frames"]["time"])

        def z_of(pid, t):
            s = P.get(str(pid))
            if s is None:
                return 0.0
            return s["z"][min(len(times) - 1, int(np.searchsorted(times, t)))]

        for s in P.values():
            for i, z in enumerate(s["z"]):
                if z < split:
                    s["x"][i] = round(s["x"][i] + ox, 1)
                    s["y"][i] = round(s["y"][i] + oy, 1)
        for e in r["events"]:
            if e["type"] in ("smoke", "molotov", "flash", "he"):
                low = e["z"] < split
            elif e["type"] == "kill":
                if e.get("ax") is not None and e["attacker"] is not None and z_of(e["attacker"], e["t"]) < split:
                    e["ax"], e["ay"] = e["ax"] + ox, e["ay"] + oy
                low = z_of(e["victim"], e["t"]) < split
            elif e["type"] in ("planted", "defused", "exploded"):
                low = e.get("x") is not None and e["player"] is not None and z_of(e["player"], e["t"]) < split
            else:
                continue
            if low and e.get("x") is not None:
                e["x"], e["y"] = e["x"] + ox, e["y"] + oy
        nade = (r.get("pred") or {}).get("nade", {})
        for pid, arr in nade.items():
            zs = P[pid]["z"]
            for i, c in enumerate(arr):
                if c and zs[i] < split:  # lands on the thrower's floor (good enough for a hint)
                    c["x"], c["y"] = round(c["x"] + ox), round(c["y"] + oy)


def impact_and_turning(m: dict) -> None:
    """Win probability added: each kill, plant and defuse moves the round's win odds; the player who
    did it gets the swing for their side, the victim of a kill loses it. Turning points are the biggest
    swings of the match."""
    wpa = {p["id"]: 0.0 for p in m["players"]}
    swings = []
    names = {p["id"]: p["name"] for p in m["players"]}
    for ri, r in enumerate(m["rounds"]):
        win = np.array(r["pred"]["win_ct"]) if r.get("pred") else None
        if win is None:
            continue
        times = np.array(r["frames"]["time"])

        rw: dict[int, float] = {}  # this round's win % added per player

        def add(pid, v):
            if pid in wpa:
                wpa[pid] += v
                rw[pid] = rw.get(pid, 0.0) + v

        def at(t: float) -> tuple[float, float]:
            i = int(np.searchsorted(times, t))
            # Just before the event vs ~1 s after it settles (the 4 Hz frames straddle the tick).
            return float(win[max(0, i - 1)]), float(win[min(len(win) - 1, i + 4)])

        for e in r["events"]:
            if e["type"] not in ("kill", "planted", "defused"):
                continue
            before, after = at(e["t"])
            d_ct = after - before
            if e["type"] == "kill":
                a, v = e["attacker"], e["victim"]
                side_v = r["sides"].get(str(v))
                if side_v is None:
                    continue
                d_v = d_ct if side_v == "CT" else -d_ct  # change for the victim's team (negative)
                if a is not None and a != v and r["sides"].get(str(a)) != side_v:
                    add(a, -d_v)
                add(v, d_v * 0.5)
                who = names.get(a, "World") if a is not None else "World"
                label = f"{who} kills {names.get(v, '?')}"
                actor_side = r["sides"].get(str(a)) if a is not None else None
            else:
                pl = e["player"]
                side = "T" if e["type"] == "planted" else "CT"
                d = d_ct if side == "CT" else -d_ct
                add(pl, d)
                label = f"{names.get(pl, '?')} {'plants' if e['type'] == 'planted' else 'defuses'}" + (
                    f" at {e['site']}" if e.get("site") else "")
                actor_side = side
            swings.append({"round": ri, "t": round(e["t"], 2), "delta": round(d_ct, 3), "label": label,
                           "side": actor_side, "before": round(before, 3), "after": round(after, 3)})
        r["impact"] = {str(k): round(100 * v, 1) for k, v in rw.items()}
        r["mvp"] = max(rw, key=rw.get) if rw else None
    n = max(1, len(m["rounds"]))
    for s in m["stats"]:
        s["impact"] = round(100 * wpa.get(s["id"], 0.0) / n, 1)  # win % added per round
        s["rating"] = round(0.35 * s["kills"] / n / 0.7 + 0.25 * s["adr"] / 78 + 0.15 * s["kast"] / 72
                            + 0.25 * (1 + s["impact"] / 10) - 0.1 * (s["deaths"] / n / 0.68 - 1), 2)
    m["mvp"] = max(m["stats"], key=lambda s: s["rating"])["id"] if m["stats"] else None
    swings.sort(key=lambda s: -abs(s["delta"]))
    m["turning"] = swings[:12]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="data/tactical/labels")
    ap.add_argument("--maps", default="data/tactical/maps")
    ap.add_argument("--models", default="runs/tactical")
    ap.add_argument("--match", required=True)
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args()
    matches = pd.read_parquet(Path(args.labels) / "matches.parquet")
    row = matches[matches.match_id == args.match].iloc[0]
    meta = json.loads((Path(args.maps) / f"{row['map']}.json").read_text())
    d = Path(args.labels) / args.match
    m = build_match(pd.read_parquet(d / "states.parquet"), pd.read_parquet(d / "events.parquet"), row["map"],
                    places=[p["name"] for p in meta["places"]])
    m = predict_match(m, meta, Models(Path(args.models)))
    Path(args.out).write_text(json.dumps(m, separators=(",", ":")))
    print(f"wrote {args.out}: {len(m['rounds'])} rounds, {Path(args.out).stat().st_size / 1e6:.1f} MB, split {row['split']}")
    for s in sorted(m["stats"], key=lambda s: -s["impact"]):
        print(s)
    for t in m["turning"][:6]:
        print(t)


if __name__ == "__main__":
    main()
