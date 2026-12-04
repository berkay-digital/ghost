"""Build the tactical training tables: features (features.py) plus labels, one parquet pair per match.

  python -m ghost.tactical.dataset --labels data/tactical/labels --maps data/tactical/maps --out data/tactical/feats

Global rows (2 Hz snapshots) get:  y_win (CT wins the round), y_plant (bomb gets planted later),
                                   y_site_a (planted at A; NaN when no plant or already planted).
Player rows get:  y_die (dies within DIE_S), y_kill (gets a kill within DIE_S),
                  fx{k}/fy{k} (position k seconds ahead, NaN if dead by then),
                  y_place (place id PLACE_S ahead), y_nade (type of the next own grenade that lands
                  within NADE_S: 0 none, 1 smoke, 2 flash, 3 molotov, 4 he) and its landing nade_x/nade_y.
"""

from __future__ import annotations

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd

from ghost.tactical.features import round_snapshots, site_centres
from ghost.tactical.replay import build_match

DIE_S = 5.0
GHOST_S = (1, 2, 3)
PLACE_S = 10
NADE_S = 3.0
NADES = {"smoke": 1, "flash": 2, "molotov": 3, "he": 4}


def labels(m: dict, g: pd.DataFrame, p: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    hz = m["hz"]
    g = g.copy()
    p = p.copy()
    for col in ("y_win", "y_plant", "y_site_a"):
        g[col] = np.nan
    for col in ("y_die", "y_kill", "y_place", "y_nade", "nade_x", "nade_y", *[f"f{a}{k}" for k in GHOST_S for a in "xy"]):
        p[col] = np.nan
    p["y_nade"] = 0.0
    for ri, r in enumerate(m["rounds"]):
        gi = g.index[g["round"] == ri]
        plant = next((e for e in r["events"] if e["type"] == "planted"), None)
        g.loc[gi, "y_win"] = float(r["winner"] == "CT")
        g.loc[gi, "t_plant"] = plant["t"] if plant else np.nan  # for evaluation only, never a feature
        before = gi[g.loc[gi, "t"].to_numpy() < (plant["t"] if plant else 1e9)]
        g.loc[before, "y_plant"] = float(plant is not None)
        if plant and plant.get("site") in ("A", "B"):
            g.loc[before, "y_site_a"] = float(plant["site"] == "A")

        pi = p.index[p["round"] == ri]
        if not len(pi):
            continue
        sub = p.loc[pi]
        t = sub["t"].to_numpy()
        fi = sub["frame"].to_numpy()
        pid = sub["pid"].to_numpy()
        kills = [e for e in r["events"] if e["type"] == "kill"]
        nades = [e for e in r["events"] if e["type"] in NADES]
        n_frames = len(r["frames"]["time"])
        die = np.zeros(len(sub))
        kil = np.zeros(len(sub))
        nade = np.zeros(len(sub))
        nx = np.full(len(sub), np.nan)
        ny = np.full(len(sub), np.nan)
        for e in kills:
            hit = (t < e["t"]) & (e["t"] <= t + DIE_S)
            die[hit & (pid == str(e["victim"]))] = 1
            if e["attacker"] is not None and e["attacker"] != e["victim"]:
                kil[hit & (pid == str(e["attacker"]))] = 1
        for e in sorted(nades, key=lambda e: -e["t"]):  # earliest wins
            if e["player"] is None:
                continue
            hit = (t < e["t"]) & (e["t"] <= t + NADE_S) & (pid == str(e["player"]))
            nade[hit] = NADES[e["type"]]
            nx[hit] = e["x"]
            ny[hit] = e["y"]
        p.loc[pi, "y_die"] = die
        p.loc[pi, "y_kill"] = kil
        p.loc[pi, "y_nade"] = nade
        p.loc[pi, "nade_x"] = nx
        p.loc[pi, "nade_y"] = ny
        P = r["players"]
        for k in GHOST_S:
            j = fi + k * hz
            ok = j < n_frames
            fx = np.full(len(sub), np.nan)
            fy = np.full(len(sub), np.nan)
            for n, (q, jj) in enumerate(zip(pid, j)):
                if ok[n] and P[q]["alive"][jj]:
                    fx[n] = P[q]["x"][jj]
                    fy[n] = P[q]["y"][jj]
            p.loc[pi, f"fx{k}"] = fx
            p.loc[pi, f"fy{k}"] = fy
        j = fi + PLACE_S * hz
        pl = np.full(len(sub), np.nan)
        for n, (q, jj) in enumerate(zip(pid, j)):
            if jj < n_frames and P[q]["alive"][jj]:
                pl[n] = P[q]["place"][jj]
        p.loc[pi, "y_place"] = pl
    return g, p


def one(args: tuple[str, str, str, str, str]) -> str:
    try:
        return _one(args)
    except Exception as e:  # noqa: BLE001 - one bad match must not stop the build
        import traceback
        return f"{args[0]} FAILED {e!r}\n{traceback.format_exc()}"


def _one(args: tuple[str, str, str, str, str]) -> str:
    mid, map_name, split, labels_dir, maps_dir = args
    out = Path(OUT)
    if (out / f"{mid}.p.parquet").exists():
        return f"{mid} cached"
    d = Path(labels_dir) / mid
    meta = json.loads((Path(maps_dir) / f"{map_name}.json").read_text())
    m = build_match(pd.read_parquet(d / "states.parquet"), pd.read_parquet(d / "events.parquet"), map_name,
                    places=[p["name"] for p in meta["places"]])
    m["id"] = mid
    g, p = round_snapshots(m, site_centres(meta["places"]))
    g, p = labels(m, g, p)
    for df in (g, p):
        df["split"] = split
    g.to_parquet(out / f"{mid}.g.parquet")
    p.to_parquet(out / f"{mid}.p.parquet")
    return f"{mid} {len(m['rounds'])} rounds, {len(g)} snaps, {len(p)} player rows"


OUT = ""


def main() -> None:
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="data/tactical/labels")
    ap.add_argument("--maps", default="data/tactical/maps")
    ap.add_argument("--out", default="data/tactical/feats")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()
    OUT = args.out
    Path(OUT).mkdir(parents=True, exist_ok=True)
    matches = pd.read_parquet(Path(args.labels) / "matches.parquet")
    jobs = [(r.match_id, r.map, r.split, args.labels, args.maps) for r in matches.itertuples()
            if (Path(args.labels) / r.match_id / "events.parquet").exists()]
    print(f"{len(jobs)} matches", flush=True)
    with ProcessPoolExecutor(args.workers, initializer=_init, initargs=(OUT,)) as ex:
        for n, msg in enumerate(ex.map(one, jobs), 1):
            print(f"{n}/{len(jobs)} {msg}", flush=True)


def _init(out: str) -> None:
    global OUT
    OUT = out


if __name__ == "__main__":
    main()
