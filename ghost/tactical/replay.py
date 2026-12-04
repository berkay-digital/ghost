"""Turn one match's game state + events into the app's analysis format (JSON).

The same structure is produced for uploaded demos by the web app's parser, so the
training features (features.py) and the app read identical fields.

Usage: python -m ghost.tactical.replay --labels data/tactical/labels --match 01a521b95f -o match.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ghost.tactical.items import GRENADES, PRIMARY, item, kind

HZ = 4  # frames per second in the replay
TICKRATE = 64
STEP = TICKRATE // HZ
PRE = 2 * TICKRATE  # replay starts 2 s before the freeze time ends
POST = 2 * TICKRATE  # and runs 2 s past the round end


def rounds_table(ev: pd.DataFrame) -> pd.DataFrame:
    piv = ev[ev.event.isin(["round_start", "round_freeze_end", "round_end", "bomb_planted"])].pivot_table(
        index="round_idx", columns="event", values="tick", aggfunc="min")
    ends = ev[ev.event == "round_end"].set_index("round_idx")[["winner", "reason"]]
    r = piv.join(ends, how="inner").dropna(subset=["round_freeze_end", "round_end"])
    return r.reset_index()


def _sides(st: pd.DataFrame, tick: int) -> dict[int, str]:
    at = st[st.tick == tick]
    return {int(p): ("CT" if t == 3 else "T") for p, t in zip(at.player_id, at.team_num) if pd.notna(t) and int(t) in (2, 3)}


def build_match(states: pd.DataFrame, events: pd.DataFrame, map_name: str, places: list[str] | None = None) -> dict:
    rt = rounds_table(events)
    states = states.sort_values(["tick", "player_id"])
    place_names = places if places is not None else sorted(x for x in states.last_place_name.dropna().unique() if x)
    place_idx = {p: i for i, p in enumerate(place_names)}
    pids = sorted(int(p) for p in states.player_id.unique())

    rounds = []
    first_sides = None
    for r in rt.itertuples():
        fe, end = int(r.round_freeze_end), int(r.round_end)
        if end <= fe:  # broken round in the source data: ends before it starts
            continue
        ticks = np.arange(fe - PRE, end + POST + 1, STEP)
        rs = states[(states.round_idx == r.round_idx)]
        if rs.empty:
            continue
        sides = _sides(rs, int(rs.tick[rs.tick >= fe].min()) if (rs.tick >= fe).any() else int(rs.tick.min()))
        if first_sides is None:
            first_sides = sides
        # Nearest earlier state for each frame tick (states are per tick, so this is exact inside the round).
        players = {}
        for pid in pids:
            ps = rs[rs.player_id == pid].set_index("tick").sort_index()
            if ps.empty:
                continue
            idx = ps.index.searchsorted(ticks, side="right") - 1
            idx = idx.clip(0, len(ps) - 1)
            f = ps.iloc[idx]
            inv = f.inventory_ids.tolist()
            prim = [next((i for i in (v if v is not None else []) if kind(int(i)) in PRIMARY), 0) for v in inv]
            util = {g: [sum(1 for i in (v if v is not None else []) if kind(int(i)) == g) for v in inv] for g in GRENADES}
            players[str(pid)] = {
                "x": np.round(f.pos_x.to_numpy(float), 1).tolist(),
                "y": np.round(f.pos_y.to_numpy(float), 1).tolist(),
                "z": np.round(f.pos_z.to_numpy(float), 1).tolist(),
                "yaw": np.round(f.yaw.to_numpy(float), 1).tolist(),
                "hp": f.health.fillna(0).astype(int).tolist(),
                "armor": f.armor_value.fillna(0).astype(int).tolist(),
                "helmet": f.has_helmet.fillna(False).astype(int).tolist(),
                "alive": f.player_alive.fillna(False).astype(int).tolist(),
                "weapon": f.active_weapon_id.fillna(0).astype(int).tolist(),
                "primary": [int(p) for p in prim],
                "money": f.balance.fillna(0).astype(int).tolist(),
                "bomb": f.has_bomb.fillna(False).astype(int).tolist(),
                "kit": f.has_defuser.fillna(False).astype(int).tolist(),
                "flash": np.round(f.flash_duration.fillna(0).to_numpy(float), 2).tolist(),
                "place": [place_idx.get(p, -1) for p in f.last_place_name.fillna("").tolist()],
                "util": util,
            }
        re = events[(events.round_idx == r.round_idx) & (events.tick >= fe - PRE) & (events.tick <= end + POST)]
        evs = []
        smoke_end = {int(e.entity_id): int(e.tick) for e in re[re.event == "smokegrenade_expired"].itertuples()
                     if pd.notna(e.entity_id)}
        fire_end = {int(e.entity_id): int(e.tick) for e in re[re.event == "inferno_expire"].itertuples()
                    if pd.notna(e.entity_id)}
        for e in re.itertuples():
            t = round((int(e.tick) - fe) / TICKRATE, 3)
            pid = None if pd.isna(e.player_id) else int(e.player_id)
            if e.event == "player_death":
                evs.append({"t": t, "type": "kill", "victim": pid,
                            "attacker": None if pd.isna(e.attacker_id) else int(e.attacker_id),
                            "assister": None if pd.isna(e.assister_id) else int(e.assister_id),
                            "weapon": None if pd.isna(e.weapon_id) else int(e.weapon_id),
                            "headshot": bool(e.headshot) if pd.notna(e.headshot) else False,
                            "through_smoke": bool(e.through_smoke) if pd.notna(e.through_smoke) else False,
                            "x": float(e.player_x), "y": float(e.player_y),
                            "ax": None if pd.isna(e.attacker_x) else float(e.attacker_x),
                            "ay": None if pd.isna(e.attacker_y) else float(e.attacker_y)})
            elif e.event == "player_hurt" and pd.notna(e.attacker_id):
                evs.append({"t": t, "type": "hurt", "victim": pid, "attacker": int(e.attacker_id),
                            "dmg": int(e.dmg_health) if pd.notna(e.dmg_health) else 0})
            elif e.event in ("smokegrenade_detonate", "inferno_startburn", "flashbang_detonate", "hegrenade_detonate"):
                g = {"smokegrenade_detonate": "smoke", "inferno_startburn": "molotov",
                     "flashbang_detonate": "flash", "hegrenade_detonate": "he"}[e.event]
                ent = None if pd.isna(e.entity_id) else int(e.entity_id)
                end_tick = (smoke_end if g == "smoke" else fire_end).get(ent) if g in ("smoke", "molotov") else None
                dur = round((end_tick - int(e.tick)) / TICKRATE, 2) if end_tick else (18.0 if g == "smoke" else 7.0 if g == "molotov" else 0.0)
                evs.append({"t": t, "type": g, "player": pid, "x": float(e.event_x), "y": float(e.event_y),
                            "z": float(e.event_z), "duration": dur})
            elif e.event == "grenade_thrown":
                evs.append({"t": t, "type": "throw", "player": pid, "item": None if pd.isna(e.weapon_id) else int(e.weapon_id)})
            elif e.event in ("bomb_planted", "bomb_defused", "bomb_exploded"):
                evs.append({"t": t, "type": e.event.removeprefix("bomb_"), "player": pid,
                            "site": None if pd.isna(e.site) else ("A" if "A" in str(e.site) else "B"),
                            "x": None if pd.isna(e.player_x) else float(e.player_x),
                            "y": None if pd.isna(e.player_y) else float(e.player_y)})
        score = rs[rs.tick >= fe].head(1)
        rounds.append({
            "idx": int(r.round_idx), "number": len(rounds) + 1,
            "freeze_end_tick": fe, "end_tick": end,
            "winner": str(r.winner), "reason": str(r.reason),
            "score": {"ct": int(score.ct_score.iloc[0]) if len(score) else 0, "t": int(score.t_score.iloc[0]) if len(score) else 0},
            "sides": {str(k): v for k, v in sides.items()},
            "frames": {"tick": ticks.tolist(), "time": np.round((ticks - fe) / TICKRATE, 3).tolist()},
            "players": players,
            "events": evs,
        })

    team_of = {pid: ("team1" if side == "CT" else "team2") for pid, side in (first_sides or {}).items()}
    # Substitutes, bots and late joiners: take the team most of their side-mates already belong to,
    # in the first round they appear.
    for r in rounds:
        for k, side in r["sides"].items():
            pid = int(k)
            if pid in team_of:
                continue
            mates = [team_of[int(q)] for q, sd in r["sides"].items() if sd == side and int(q) in team_of]
            if mates:
                team_of[pid] = max(set(mates), key=mates.count)
    out = {
        "version": 1,
        "map": map_name,
        "tickrate": TICKRATE, "hz": HZ,
        "places": place_names,
        "teams": {"team1": {"name": "Team 1", "start_side": "CT"}, "team2": {"name": "Team 2", "start_side": "T"}},
        "players": [{"id": p, "name": f"Player {i + 1}", "team": team_of.get(p, "team1")} for i, p in enumerate(pids)],
        "rounds": rounds,
    }
    out["stats"] = match_stats(out)
    return out


def match_stats(m: dict) -> list[dict]:
    """Kills, deaths, assists, ADR and KAST per player over the match."""
    pl = {p["id"]: {"id": p["id"], "kills": 0, "deaths": 0, "assists": 0, "damage": 0, "kast_rounds": 0, "headshots": 0}
          for p in m["players"]}
    n = len(m["rounds"])
    for r in m["rounds"]:
        kast = set()
        deaths = {}
        hp_left = {p: 100 for p in pl}  # damage counts only up to the victim's remaining health
        for e in r["events"]:
            if e["type"] == "hurt" and e["attacker"] in pl and e["attacker"] != e["victim"] and e["victim"] in hp_left:
                if r["sides"].get(str(e["attacker"])) != r["sides"].get(str(e["victim"])):
                    d = min(e["dmg"], hp_left[e["victim"]])
                    hp_left[e["victim"]] -= d
                    pl[e["attacker"]]["damage"] += d
            if e["type"] == "kill":
                v, a = e["victim"], e["attacker"]
                if v in pl:
                    pl[v]["deaths"] += 1
                    deaths[v] = e["t"]
                if a in pl and a != v and r["sides"].get(str(a)) != r["sides"].get(str(v)):
                    pl[a]["kills"] += 1
                    pl[a]["headshots"] += int(e["headshot"])
                    kast.add(a)
                    # Traded: the killer dies within 5 s.
                    for e2 in r["events"]:
                        if e2["type"] == "kill" and e2["victim"] == a and 0 <= e2["t"] - e["t"] <= 5:
                            kast.add(v)
                if e.get("assister") in pl:
                    pl[e["assister"]]["assists"] += 1
                    kast.add(e["assister"])
        for p in pl:
            if p not in deaths:
                kast.add(p)  # survived
        for p in kast:
            if p in pl:
                pl[p]["kast_rounds"] += 1
    out = []
    for p in pl.values():
        out.append({**p, "adr": round(p["damage"] / max(1, n), 1), "kast": round(100 * p["kast_rounds"] / max(1, n), 1)})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="data/tactical/labels")
    ap.add_argument("--match", required=True)
    ap.add_argument("-o", "--out", required=True)
    args = ap.parse_args()
    d = Path(args.labels) / args.match
    matches = pd.read_parquet(Path(args.labels) / "matches.parquet")
    map_name = matches.loc[matches.match_id == args.match, "map"].iloc[0]
    m = build_match(pd.read_parquet(d / "states.parquet"), pd.read_parquet(d / "events.parquet"), map_name)
    Path(args.out).write_text(json.dumps(m, separators=(",", ":")))
    print(f"wrote {args.out}: {len(m['rounds'])} rounds, {Path(args.out).stat().st_size / 1e6:.1f} MB")
    for s in sorted(m["stats"], key=lambda s: -s["kills"]):
        print(s)


if __name__ == "__main__":
    main()
