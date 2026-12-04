"""Features for the tactical models, computed from the analysis format (replay.py).

Training (pro matches) and inference (uploaded demos) both build the analysis dict first and
then call these functions, so the models always see identically computed inputs.

Snapshots are taken at 2 Hz (every second 4 Hz frame) from freeze end to round end.
"""

from __future__ import annotations

import math

import numpy as np
import pandas as pd

from ghost.tactical.items import item

MAPS = ["de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_overpass"]
SNAP_EVERY = 2  # frames (4 Hz) per snapshot -> 2 Hz
NEAR_SITE = 900.0  # game units
FORM_PRIOR = 3.0  # rounds of "average" form mixed in early in a match


def site_centres(places: list[dict]) -> dict[str, np.ndarray]:
    out = {}
    for p in places:
        if p["name"] in ("BombsiteA", "BombsiteB"):
            out[p["name"][-1]] = np.array([p.get("rx", p["x"]), p.get("ry", p["y"]), p.get("z", 0.0)])
    return out


def player_form(m: dict) -> list[dict[str, float]]:
    """Form of each player before each round: a rating-lite from earlier rounds of this match,
    shrunk toward 1.0 when there are few rounds. form[r][pid]."""
    stats = {p["id"]: {"k": 0, "d": 0, "dmg": 0, "kast": 0} for p in m["players"]}
    out = []
    for n, r in enumerate(m["rounds"]):
        cur = {}
        for pid, s in stats.items():
            if n == 0:
                cur[str(pid)] = 1.0
                continue
            raw = 0.45 * (s["k"] / n) / 0.72 + 0.35 * (s["dmg"] / n) / 78 + 0.2 * (s["kast"] / n) / 0.72 - 0.15 * ((s["d"] / n) / 0.68 - 1)
            cur[str(pid)] = (n * raw + FORM_PRIOR) / (n + FORM_PRIOR)
        out.append(cur)
        # Update with this round.
        hp_left = {p: 100 for p in stats}
        kast = set()
        died = set()
        for e in r["events"]:
            if e["type"] == "hurt" and e["attacker"] in stats and e["victim"] in hp_left and \
                    r["sides"].get(str(e["attacker"])) != r["sides"].get(str(e["victim"])):
                d = min(e["dmg"], hp_left[e["victim"]])
                hp_left[e["victim"]] -= d
                stats[e["attacker"]]["dmg"] += d
            if e["type"] == "kill":
                v, a = e["victim"], e["attacker"]
                if v in stats:
                    stats[v]["d"] += 1
                    died.add(v)
                if a in stats and a != v and r["sides"].get(str(a)) != r["sides"].get(str(v)):
                    stats[a]["k"] += 1
                    kast.add(a)
                if e.get("assister") in stats:
                    kast.add(e["assister"])
        for p in stats:
            if p not in died:
                kast.add(p)
        for p in kast:
            stats[p]["kast"] += 1
    return out


def _active_utility(events: list[dict], t: float):
    """Smokes and fires burning at time t: list of (type, x, y)."""
    out = []
    for e in events:
        if e["type"] in ("smoke", "molotov") and e["t"] <= t < e["t"] + e["duration"]:
            out.append((e["type"], e["x"], e["y"]))
    return out


def round_snapshots(m: dict, sites: dict[str, np.ndarray], every: int = SNAP_EVERY,
                    ) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Global (one row per snapshot) and per-player (one row per alive player per snapshot) tables.

    Both carry round/frame indices so labels and predictions can be joined back to frames.
    Training uses every 2nd frame; inference uses every frame (every=1)."""
    forms = player_form(m)
    map_id = MAPS.index(m["map"]) if m["map"] in MAPS else -1
    g_rows, p_rows = [], []
    A, B = sites.get("A"), sites.get("B")
    for ri, r in enumerate(m["rounds"]):
        times = np.array(r["frames"]["time"])
        ids = list(r["players"])
        side = r["sides"]
        form = forms[ri]
        plant = next((e for e in r["events"] if e["type"] == "planted"), None)
        kills = [e for e in r["events"] if e["type"] == "kill"]
        P = r["players"]
        X = {p: np.array(P[p]["x"]) for p in ids}
        Y = {p: np.array(P[p]["y"]) for p in ids}
        Z = {p: np.array(P[p]["z"]) for p in ids}
        best = {s: max((form.get(p, 1.0), p) for p in ids if side.get(p) == s)[1] if any(side.get(p) == s for p in ids) else None
                for s in ("CT", "T")}
        for fi in range(0, len(times), every):
            t = float(times[fi])
            if t < 0:
                continue
            planted = plant is not None and plant["t"] <= t
            alive = {p: bool(P[p]["alive"][fi]) for p in ids}
            row = {"match": m.get("id", ""), "round": ri, "frame": fi, "t": t, "map": map_id,
                   "planted": int(planted), "t_since_plant": (t - plant["t"]) if planted else -1.0,
                   "plant_site": (1 if plant["site"] == "A" else 2) if planted and plant.get("site") else 0,
                   "round_number": r["number"], "ct_score": r["score"]["ct"], "t_score": r["score"]["t"]}
            pos = {}
            for s in ("CT", "T"):
                mine = [p for p in ids if side.get(p) == s and alive[p]]
                pre = s.lower()
                row[f"{pre}_alive"] = len(mine)
                row[f"{pre}_hp"] = sum(P[p]["hp"][fi] for p in mine)
                row[f"{pre}_armor"] = sum(1 for p in mine if P[p]["armor"][fi] > 0)
                row[f"{pre}_helmets"] = sum(P[p]["helmet"][fi] for p in mine)
                row[f"{pre}_money"] = sum(P[p]["money"][fi] for p in mine)
                kinds = [item(P[p]["primary"][fi])[1] for p in mine]
                row[f"{pre}_rifles"] = sum(1 for k in kinds if k == "rifle")
                row[f"{pre}_snipers"] = sum(1 for k in kinds if k == "sniper")
                row[f"{pre}_smgs"] = sum(1 for k in kinds if k in ("smg", "heavy"))
                row[f"{pre}_eq"] = sum(item(P[p]["primary"][fi])[2] + (1000 if P[p]["armor"][fi] else 0) for p in mine)
                for u in ("smoke", "flash", "molotov", "he"):
                    row[f"{pre}_{u}"] = sum(P[p]["util"][u][fi] for p in mine)
                row[f"{pre}_flashed"] = sum(1 for p in mine if P[p]["flash"][fi] > 0.5)
                fs = [form.get(p, 1.0) for p in mine]
                row[f"{pre}_form_sum"] = sum(fs)
                row[f"{pre}_form_max"] = max(fs) if fs else 0.0
                row[f"{pre}_best_alive"] = int(best[s] is not None and alive.get(best[s], False))
                xyz = np.array([[X[p][fi], Y[p][fi], Z[p][fi]] for p in mine]) if mine else np.zeros((0, 3))
                pos[s] = xyz
                for name, c in (("a", A), ("b", B)):
                    if c is None or not len(xyz):
                        row[f"{pre}_near_{name}"] = 0
                        row[f"{pre}_dist_{name}"] = 4000.0
                        continue
                    d = np.linalg.norm(xyz - c, axis=1)
                    row[f"{pre}_near_{name}"] = int((d < NEAR_SITE).sum())
                    row[f"{pre}_dist_{name}"] = float(d.min())
            row["ct_kit"] = sum(P[p]["kit"][fi] for p in ids if side.get(p) == "CT" and alive[p])
            row["bomb_carried"] = int(any(P[p]["bomb"][fi] for p in ids if side.get(p) == "T" and alive[p]))
            if len(pos.get("CT", [])) and len(pos.get("T", [])):
                dd = np.linalg.norm(pos["CT"][:, None, :2] - pos["T"][None, :, :2], axis=2)
                row["min_enemy_dist"] = float(dd.min())
            else:
                row["min_enemy_dist"] = 5000.0
            util = _active_utility(r["events"], t)
            for name, c in (("a", A), ("b", B)):
                row[f"smokes_{name}"] = sum(1 for u in util if u[0] == "smoke" and c is not None and math.hypot(u[1] - c[0], u[2] - c[1]) < 1100)
            row["fires"] = sum(1 for u in util if u[0] == "molotov")
            row["kills_so_far"] = sum(1 for k in kills if k["t"] <= t)
            g_rows.append(row)

            # Per-player rows.
            for p in ids:
                if not alive[p]:
                    continue
                s = side.get(p)
                if s not in ("CT", "T"):
                    continue
                other = "T" if s == "CT" else "CT"
                me = np.array([X[p][fi], Y[p][fi], Z[p][fi]])
                en = pos.get(other, np.zeros((0, 3)))
                tm = pos.get(s, np.zeros((0, 3)))
                de = np.linalg.norm(en[:, :2] - me[:2], axis=1) if len(en) else np.array([5000.0])
                dt_ = np.linalg.norm(tm[:, :2] - me[:2], axis=1) if len(tm) else np.array([5000.0])
                prev = max(0, fi - 1)
                vx = (X[p][fi] - X[p][prev]) * 4
                vy = (Y[p][fi] - Y[p][prev]) * 4
                pk = item(P[p]["primary"][fi])[1]
                p_rows.append({
                    "match": m.get("id", ""), "round": ri, "frame": fi, "pid": p, "t": t, "map": map_id,
                    "ct": int(s == "CT"), "x": me[0], "y": me[1], "z": me[2], "vx": vx, "vy": vy, "speed": math.hypot(vx, vy),
                    "cyaw": math.cos(math.radians(P[p]["yaw"][fi])), "syaw": math.sin(math.radians(P[p]["yaw"][fi])),
                    "hp": P[p]["hp"][fi], "armor": int(P[p]["armor"][fi] > 0), "helmet": P[p]["helmet"][fi],
                    "rifle": int(pk == "rifle"), "sniper": int(pk == "sniper"), "smg": int(pk in ("smg", "heavy")),
                    "pistol_only": int(not P[p]["primary"][fi]),
                    "smokes": P[p]["util"]["smoke"][fi], "flashes": P[p]["util"]["flash"][fi],
                    "mollies": P[p]["util"]["molotov"][fi], "hes": P[p]["util"]["he"][fi],
                    "flashed": P[p]["flash"][fi], "bomb": P[p]["bomb"][fi], "kit": P[p]["kit"][fi],
                    "place": P[p]["place"][fi], "form": form.get(p, 1.0),
                    "enemy_min": float(de.min()), "enemies_800": int((de < 800).sum()), "enemies_1500": int((de < 1500).sum()),
                    "mates_600": int((dt_ < 600).sum()) - 1, "mates_alive": int(len(tm)), "enemies_alive": int(len(en)),
                    "planted": int(planted),
                    "dist_a": float(np.linalg.norm(me - A)) if A is not None else 4000.0,
                    "dist_b": float(np.linalg.norm(me - B)) if B is not None else 4000.0,
                })
    return pd.DataFrame(g_rows), pd.DataFrame(p_rows)
