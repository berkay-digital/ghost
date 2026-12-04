"""Analyze an uploaded CS2 demo: parse it into the dataset's tables, then run predict.py.

  python -m ghost.tactical.analyze --demo match.dem --out analysis.json [--models runs/tactical --maps data/tactical/maps]

Prints one JSON object per line on stdout so the web server can stream progress:
  {"stage": "header", "map": "de_mirage"}
  {"stage": "parsed", "rounds": 24, "facts": [...]}
  {"stage": "models"}
  {"stage": "done", "rounds": 24}
  {"stage": "error", "message": "..."}        (exit code 1)
Uses demoparser2 0.42.1, the parser the training data was built with, so features match.
Player names and Steam IDs never leave this script: players become Player 1 to 10.
"""

from __future__ import annotations

import os

# Bound thread count so the parser's thread pool reserves less address space and stays within
# the memory cap set in main(). Must be set before numpy, LightGBM, or the parser load.
for _k in ("RAYON_NUM_THREADS", "OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "POLARS_MAX_THREADS"):
    os.environ.setdefault(_k, "2")

import argparse
import json
import math
import re
import resource
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from ghost.tactical.features import MAPS, site_centres
from ghost.tactical.items import ITEMS
from ghost.tactical.predict import Models, predict_match
from ghost.tactical.replay import build_match

PROPS = ["X", "Y", "Z", "yaw", "last_place_name", "health", "armor_value", "has_helmet", "has_defuser", "balance",
         "flash_duration", "team_num", "is_alive", "inventory_as_ids", "active_weapon_name"]
EVENTS = ["round_start", "round_freeze_end", "round_end", "round_announce_match_start", "player_death", "player_hurt",
          "smokegrenade_detonate", "smokegrenade_expired", "inferno_startburn", "inferno_expire", "flashbang_detonate",
          "hegrenade_detonate", "grenade_thrown", "bomb_planted", "bomb_defused", "bomb_exploded"]
SAMPLE_EVERY = 4  # ticks; frames are built every 16 ticks from the nearest earlier sample
# Sanity bounds for untrusted demos, checked before the expensive per-tick parse.
TICKRATE = 64
MAX_SPAN_TICKS = 3 * 3600 * TICKRATE  # a match longer than 3 hours is not a match demo
MAX_ROUNDS = 60
MAX_ROUND_TICKS = 6 * 60 * TICKRATE
MAX_EVENT_ROWS = 200_000
MAX_PLAYERS = 14
MEMORY_LIMIT_GB = float(os.environ.get("GHOST_ANALYZER_MEMORY_GB", "3"))
NAME2ID = {name.lower(): i for i, (name, _, _) in ITEMS.items()}
NAME2ID.update({"knife": 42, "c4 explosive": 49, "c4": 49, "incendiary grenade": 48, "high explosive grenade": 44,
                "zeus x27": 31, "m4a1-s": 60, "usp-s": 61, "galil ar": 13, "sg 553": 39, "ssg 08": 40, "mp5-sd": 23,
                "pp-bizon": 26, "cz75-auto": 63, "r8 revolver": 64, "desert eagle": 1, "dual berettas": 2})


# Internal weapon names used in game events.
NAME2ID.update({
    "ak47": 7, "aug": 8, "awp": 9, "famas": 10, "g3sg1": 11, "galilar": 13, "m249": 14, "m4a1": 16, "mac10": 17,
    "p90": 19, "mp5sd": 23, "ump45": 24, "xm1014": 25, "bizon": 26, "mag7": 27, "negev": 28, "sawedoff": 29,
    "tec9": 30, "taser": 31, "hkp2000": 32, "mp7": 33, "mp9": 34, "nova": 35, "p250": 36, "scar20": 38, "sg556": 39,
    "ssg08": 40, "flashbang": 43, "hegrenade": 44, "smokegrenade": 45, "molotov": 46, "decoy": 47, "incgrenade": 48,
    "inferno": 46, "c4": 49, "planted c4": 49, "m4a1 silencer": 60, "usp silencer": 61, "cz75a": 63, "revolver": 64,
    "deagle": 1, "elite": 2, "fiveseven": 3, "glock": 4,
})
# CS2 round end reasons (numeric in raw demos) in the dataset's words.
REASONS = {1: "bomb_exploded", 7: "bomb_defused", 8: "t_killed", 9: "ct_killed", 12: "time_ran_out",
           17: "t_surrender", 18: "ct_surrender"}


def say(**kw) -> None:
    print(json.dumps(kw), flush=True)


class DemoError(Exception):
    pass


def _key(steamid, name) -> str:
    try:
        s = int(steamid)
    except (TypeError, ValueError):
        s = 0
    return str(s) if s else f"bot:{name}"


def _weapon_id(name) -> int:
    if not isinstance(name, str):
        return 0
    n = name.lower().removeprefix("weapon_").replace("_", " ")
    if n.startswith("knife") or "bayonet" in n or "karambit" in n:
        return 42
    return NAME2ID.get(n, 0)


def _inventory(v) -> list[int]:
    try:
        return [int(i) for i in v if i is not None and not pd.isna(i)]
    except TypeError:  # missing value (None, NaN, pd.NA)
        return []


def _num(v):
    """A finite float, or None for missing values."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if np.isfinite(f) else None


def live_rounds(ev: dict[str, pd.DataFrame]) -> list[dict]:
    """Rounds that count: after the last match start, with a freeze end and a winner."""
    def ticks(name):
        d = ev.get(name)
        return np.sort(d.tick.to_numpy()) if d is not None and len(d) else np.array([], int)

    starts, freezes = ticks("round_start"), ticks("round_freeze_end")
    match_start = ticks("round_announce_match_start")
    t0 = match_start.max() if len(match_start) else 0
    ends = ev.get("round_end")
    if ends is None or not len(ends):
        raise DemoError("No finished rounds in this demo.")
    out = []
    prev_end = t0
    for e in ends.sort_values("tick").itertuples():
        end = int(e.tick)
        if end <= t0 or bool(getattr(e, "is_warmup_period", False) is True):
            continue
        fz = freezes[(freezes > prev_end) & (freezes < end)]
        if not len(fz):
            prev_end = end
            continue
        fe = int(fz.max())
        st = starts[(starts <= fe) & (starts >= prev_end)]
        winner = getattr(e, "winner", None)
        if isinstance(winner, (int, np.integer, float)) and not pd.isna(winner):
            winner = {2: "T", 3: "CT"}.get(int(winner))
        winner = str(winner).upper() if winner is not None else None
        if winner not in ("CT", "T"):
            prev_end = end
            continue
        reason = getattr(e, "reason", "")
        if isinstance(reason, (int, np.integer, float)) and not pd.isna(reason):
            reason = REASONS.get(int(reason), "other")
        out.append({"start": int(st.max()) if len(st) else max(prev_end, fe - 20 * 64, 0), "freeze_end": fe, "end": end,
                    "winner": winner, "reason": str(reason)})
        prev_end = end
    if not out:
        raise DemoError("No finished rounds in this demo.")
    return out


def parse_demo(path: str, meta_dir: Path) -> tuple[pd.DataFrame, pd.DataFrame, str]:
    from demoparser2 import DemoParser

    p = DemoParser(path)
    try:
        hdr = p.parse_header()
    except Exception as e:  # noqa: BLE001
        raise DemoError("This file could not be read as a CS2 demo.") from e
    map_name = str(hdr.get("map_name", ""))
    if map_name not in MAPS:
        shown = re.sub(r"[^a-z0-9_]", "", map_name.lower())[:32]
        raise DemoError(f"GHOST can read {', '.join(m.removeprefix('de_').title() for m in MAPS)} for now; this demo is on {shown or 'another map'}.")
    say(stage="header", map=map_name)

    ev = {}
    for name, df in p.parse_events(EVENTS, player=["X", "Y", "Z", "last_place_name"], other=["is_warmup_period"]):
        ev[name] = df
    if sum(len(df) for df in ev.values() if df is not None) > MAX_EVENT_ROWS:
        raise DemoError("This demo is too long for GHOST to read.")
    rounds = live_rounds(ev)
    last = max(r["end"] for r in rounds) + 64 * 6
    first = min(r["start"] for r in rounds)
    if (len(rounds) > MAX_ROUNDS or last - first > MAX_SPAN_TICKS
            or any(r["end"] - r["start"] > MAX_ROUND_TICKS for r in rounds)):
        raise DemoError("This demo is too long for GHOST to read.")
    wanted = sorted({t for r in rounds
                     for t in range(r["start"] - r["start"] % SAMPLE_EVERY, r["end"] + 64 * 6, SAMPLE_EVERY)})
    st = p.parse_ticks(PROPS, ticks=wanted)
    st = st[st.team_num.isin([2, 3])]
    if st.empty:
        raise DemoError("No player data found in this demo.")

    # Round index for each tick.
    starts = np.array([r["start"] for r in rounds])
    ends = np.array([r["end"] for r in rounds]) + 64 * 6
    def round_of(ticks: np.ndarray) -> np.ndarray:
        i = np.searchsorted(starts, ticks, side="right") - 1
        ok = (i >= 0) & (ticks <= ends[np.clip(i, 0, None)])
        return np.where(ok, i, -1)

    st = st.assign(round_idx=round_of(st.tick.to_numpy()))
    st = st[st.round_idx >= 0]

    # Players: everyone on a team during live rounds, CT side of round 1 first. Real ids stay here.
    st["key"] = [_key(s, n) for s, n in zip(st.steamid, st.name)]
    fe0 = rounds[0]["freeze_end"]
    first_side = st[st.tick >= fe0].groupby("key").team_num.first()
    seen = st.groupby("key").tick.count()
    keys = [k for k in seen[seen > 50].index]
    if len(keys) > MAX_PLAYERS:
        raise DemoError("GHOST reads 5v5 matches; this demo has too many players.")
    keys.sort(key=lambda k: (-int(first_side.get(k, 2)), k))
    pid = {k: i for i, k in enumerate(keys)}
    st = st[st.key.isin(pid)]

    # Scores before each round, per side.
    team_of_round = []
    for r in rounds:
        at = st[(st.tick >= r["freeze_end"]) & (st.round_idx == rounds.index(r))]
        team_of_round.append({k: int(t) for k, t in zip(at.key, at.team_num)})
    # A team = the set of players that started on CT in round 1; follow it across side switches.
    team_a = {k for k, t in team_of_round[0].items() if t == 3}
    wins = {"a": 0, "b": 0}
    score_rows = []
    for i, r in enumerate(rounds):
        ct_keys = {k for k, t in team_of_round[i].items() if t == 3}
        a_is_ct = len(ct_keys & team_a) >= len(ct_keys - team_a)
        score_rows.append((wins["a"], wins["b"]) if a_is_ct else (wins["b"], wins["a"]))
        a_won = (r["winner"] == "CT") == a_is_ct
        wins["a" if a_won else "b"] += 1
    sc = np.array(score_rows)

    st = st.dropna(subset=["X", "Y", "Z"])
    st = st.assign(yaw=st.yaw.fillna(0.0))
    ridx = st.round_idx.to_numpy()
    states = pd.DataFrame({
        "tick": st.tick.astype("int64"), "player_id": st.key.map(pid).astype("int64"), "round_idx": ridx,
        "yaw": st.yaw.astype(float), "pos_x": st.X.astype(float), "pos_y": st.Y.astype(float), "pos_z": st.Z.astype(float),
        "last_place_name": st.last_place_name.fillna("").astype(str),
        "active_weapon_id": [_weapon_id(n) for n in st.active_weapon_name],
        "inventory_ids": [_inventory(v) for v in st.inventory_as_ids],
        "player_alive": st.is_alive.fillna(False).astype(bool), "health": st.health.fillna(0).astype(int),
        "armor_value": st.armor_value.fillna(0).astype(int), "has_helmet": st.has_helmet.fillna(False).astype(bool),
        "has_defuser": st.has_defuser.fillna(False).astype(bool), "balance": st.balance.fillna(0).astype(int),
        "flash_duration": st.flash_duration.fillna(0).astype(float), "team_num": st.team_num.astype(int),
        "ct_score": sc[ridx, 0], "t_score": sc[ridx, 1],
    })
    states["has_bomb"] = [49 in v for v in states.inventory_ids]

    # Events in the dataset's layout.
    meta = json.loads((meta_dir / f"{map_name}.json").read_text())
    sites = site_centres(meta["places"])
    rows = []
    for i, r in enumerate(rounds):
        rows += [{"tick": r["start"], "round_idx": i, "event": "round_start"},
                 {"tick": r["freeze_end"], "round_idx": i, "event": "round_freeze_end"},
                 {"tick": r["end"], "round_idx": i, "event": "round_end", "winner": r["winner"], "reason": r["reason"]}]

    def who(df: pd.DataFrame, prefix: str) -> list:
        sid, nm = f"{prefix}_steamid", f"{prefix}_name"
        if sid not in df:
            return [None] * len(df)
        names = df[nm] if nm in df else [None] * len(df)
        return [pid.get(_key(s, n)) for s, n in zip(df[sid], names)]

    def col(df, c) -> list:
        return df[c].tolist() if c in df else [None] * len(df)

    def flag(v) -> bool:
        return bool(v) if v is not None and not pd.isna(v) else False

    for name, df in ev.items():
        if name in ("round_start", "round_freeze_end", "round_end", "round_announce_match_start") or df is None or df.empty:
            continue
        df = df.reset_index(drop=True)
        ri = round_of(df.tick.to_numpy())
        users = who(df, "user")
        attackers = who(df, "attacker")
        assisters = who(df, "assister")
        tick = df.tick.tolist()
        weapon, headshot, smoke, dmg = col(df, "weapon"), col(df, "headshot"), col(df, "thrusmoke"), col(df, "dmg_health")
        ux, uy, uz, place = col(df, "user_X"), col(df, "user_Y"), col(df, "user_Z"), col(df, "user_last_place_name")
        ax, ay = col(df, "attacker_X"), col(df, "attacker_Y")
        gx, gy, gz, ent = col(df, "x"), col(df, "y"), col(df, "z"), col(df, "entityid")
        for j in range(len(df)):
            if ri[j] < 0:
                continue
            e = {"tick": int(tick[j]), "round_idx": int(ri[j]), "event": name, "player_id": users[j]}
            if name in ("player_death", "player_hurt"):
                e.update(attacker_id=attackers[j], assister_id=assisters[j], weapon_id=_weapon_id(weapon[j]),
                         headshot=flag(headshot[j]), through_smoke=flag(smoke[j]), dmg_health=_num(dmg[j]),
                         player_x=_num(ux[j]), player_y=_num(uy[j]), attacker_x=_num(ax[j]), attacker_y=_num(ay[j]))
            elif name in ("smokegrenade_detonate", "smokegrenade_expired", "inferno_startburn", "inferno_expire",
                          "flashbang_detonate", "hegrenade_detonate"):
                if _num(gx[j]) is None or _num(gy[j]) is None:
                    continue
                e.update(event_x=_num(gx[j]), event_y=_num(gy[j]), event_z=_num(gz[j]) or 0.0, entity_id=_num(ent[j]))
            elif name == "grenade_thrown":
                e.update(weapon_id=_weapon_id(weapon[j]))
            elif name.startswith("bomb_"):
                x, y, z = _num(ux[j]), _num(uy[j]), _num(uz[j])
                site = None
                pl = place[j] if isinstance(place[j], str) else ""
                if pl in ("BombsiteA", "BombsiteB"):
                    site = pl[-1]
                elif x is not None and y is not None and sites:
                    # 3D: on Nuke the two sites are stacked above each other.
                    site = min(sites, key=lambda s: (sites[s][0] - x) ** 2 + (sites[s][1] - y) ** 2
                               + ((sites[s][2] - z) ** 2 if z is not None else 0))
                e.update(site=f"Bombsite{site}" if site else None, player_x=x, player_y=y)
            rows.append(e)
    events = pd.DataFrame(rows)
    for c in ("player_id", "attacker_id", "assister_id", "weapon_id", "entity_id", "dmg_health"):
        if c not in events:
            events[c] = pd.NA
        events[c] = pd.to_numeric(events[c], errors="coerce").astype("Int64")
    for c in ("headshot", "through_smoke", "player_x", "player_y", "attacker_x", "attacker_y", "event_x", "event_y",
              "event_z", "site", "winner", "reason"):
        if c not in events:
            events[c] = pd.NA
    return states, events.sort_values("tick").reset_index(drop=True), map_name


def facts(m: dict) -> list[str]:
    """Spoiler-free trivia for the processing screen."""
    ev = [e for r in m["rounds"] for e in r["events"]]
    kills = [e for e in ev if e["type"] == "kill"]
    out = [f"{len(m['rounds'])} rounds", f"{len(kills)} kills",
           f"{sum(1 for e in ev if e['type'] == 'smoke')} smokes", f"{sum(1 for e in ev if e['type'] == 'flash')} flashes"]
    first = [min((e["t"] for e in r["events"] if e["type"] == "kill" and e["t"] >= 0), default=None) for r in m["rounds"]]
    first = [f for f in first if f is not None]
    if first:
        out.append(f"Fastest opening kill {min(first):.0f}s into a round")
    hs = sum(1 for e in kills if e.get("headshot"))
    if kills:
        out.append(f"{round(100 * hs / len(kills))}% headshots")
    return out


def _clean(o):
    """JSON has no NaN or infinity: turn them into null."""
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_clean(v) for v in o]
    return o


def _limit_memory() -> None:
    """Hard cap on the analyzer's address space, so a hostile demo cannot take the server down."""
    cap = int(MEMORY_LIMIT_GB * 1024 ** 3)
    try:
        resource.setrlimit(resource.RLIMIT_AS, (cap, cap))
    except (ValueError, OSError):
        pass


def main() -> None:
    _limit_memory()
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--models", default="runs/tactical")
    ap.add_argument("--maps", default="data/tactical/maps")
    args = ap.parse_args()
    try:
        states, events, map_name = parse_demo(args.demo, Path(args.maps))
        meta = json.loads((Path(args.maps) / f"{map_name}.json").read_text())
        m = build_match(states, events, map_name, places=[p["name"] for p in meta["places"]])
        if not m["rounds"]:
            raise DemoError("No rounds could be rebuilt from this demo.")
        say(stage="parsed", rounds=len(m["rounds"]), facts=facts(m))
        say(stage="models")
        m = predict_match(m, meta, Models(Path(args.models)))
        out = Path(args.out)
        tmp = out.with_suffix(".part")
        tmp.write_text(json.dumps(_clean(m), separators=(",", ":"), allow_nan=False))
        os.replace(tmp, out)  # the server only ever sees a complete file
        say(stage="done", rounds=len(m["rounds"]))
    except DemoError as e:
        say(stage="error", message=str(e))
        sys.exit(1)
    except MemoryError:
        say(stage="error", message="This demo is too big for GHOST to read.")
        sys.exit(1)
    except Exception as e:  # noqa: BLE001
        say(stage="error", message="Something went wrong while reading this demo.")
        print(repr(e), file=sys.stderr)
        raise


if __name__ == "__main__":
    main()
