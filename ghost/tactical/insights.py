"""Match insights on top of the model output: the model's calls checked against what happened,
economy, clutches, extra player stats, the scorecard and the final score.

Runs inside predict.predict_match after win odds and impact exist, before display_coords
(it compares positions in real game coordinates).
"""

from __future__ import annotations

import re

import numpy as np

from ghost.tactical.items import item

UNITS_PER_M = 39.37
SITE_CALL = 0.70
DEATH_CALL = 0.50
DEATH_REARM = 0.30
NADE_CALL = 0.50
NADE_HIT_M = 8.0
DUEL_CALL = 0.65
DUEL_RANGE = 1100.0
WIN_CALL_T = 30.0
HORIZON = 5.0
NADE_VERB = {"smoke": "smokes", "flash": "flashes", "molotov": "mollies", "he": "nades"}
PLACE_FIX = {"TopofMid": "Top Mid", "TRamp": "T Ramp", "CTSpawn": "CT Spawn", "TSpawn": "T Spawn",
             "BombsiteA": "A Site", "BombsiteB": "B Site", "SnipersNest": "Sniper's Nest"}


def place_label(name: str) -> str:
    if name in PLACE_FIX:
        return PLACE_FIX[name]
    return re.sub(r"([A-Za-z])(\d)", r"\1 \2", re.sub(r"([a-z])([A-Z])", r"\1 \2", name))


def _crossings(p: np.ndarray, on: float, off: float) -> list[int]:
    """Frames where p rises to `on`; it must fall below `off` before it can fire again."""
    out, armed = [], True
    for i, v in enumerate(p):
        if armed and v >= on:
            out.append(i)
            armed = False
        elif not armed and v < off:
            armed = True
    return out


def round_calls(r: dict, names: dict, places: list[dict]) -> list[dict]:
    pred = r.get("pred") or {}
    times = np.array(r["frames"]["time"])
    live = times >= 0
    end_t = float(times[-1])
    kills = [e for e in r["events"] if e["type"] == "kill"]
    plant = next((e for e in r["events"] if e["type"] == "planted"), None)
    calls: list[dict] = []

    # Site: each time the leading site reaches 70% before the plant.
    if pred.get("site"):
        a = np.array(pred["site"]["A"])
        last = None
        for i in range(len(times)):
            if not live[i] or (plant and times[i] >= plant["t"]):
                continue
            best = "A" if a[i] >= 0.5 else "B"
            p = a[i] if best == "A" else 1 - a[i]
            if p >= SITE_CALL and best != last:
                last = best
                hit = None if not plant or not plant.get("site") else plant["site"] == best
                calls.append({"t": round(float(times[i]), 2), "kind": "site", "text": f"Bomb goes down at {best}",
                              "p": round(float(p), 3), "hit": hit})

    # Win: the winner called 30 s in.
    if pred.get("win_ct") and end_t > WIN_CALL_T:
        i = int(np.searchsorted(times, WIN_CALL_T))
        w = pred["win_ct"][i]
        side = "CT" if w >= 0.5 else "T"
        calls.append({"t": WIN_CALL_T, "kind": "win", "text": f"{side} win the round", "p": round(max(w, 1 - w), 3),
                      "hit": r["winner"] == side})

    # Death: a player's 5 s death risk crosses 50%.
    for pid, risk in (pred.get("death") or {}).items():
        alive = np.array(r["players"][pid]["alive"])
        for i in _crossings(np.array(risk), DEATH_CALL, DEATH_REARM):
            if not live[i] or not alive[i]:
                continue
            t = float(times[i])
            died = any(e["victim"] == int(pid) and t < e["t"] <= t + HORIZON for e in kills)
            calls.append({"t": round(t, 2), "kind": "death", "text": f"{names.get(int(pid), pid)} dies in the next 5 s",
                          "p": round(float(risk[i]), 3), "hit": died, "player": int(pid)})

    # Grenades: a call at 50%+, checked against that player's next grenade of that type.
    nades = [e for e in r["events"] if e["type"] in NADE_VERB]
    for pid, arr in (pred.get("nade") or {}).items():
        p = np.array([c["p"] if c else 0.0 for c in arr])
        for i in _crossings(p, NADE_CALL, 0.25):
            c = arr[i]
            if not live[i] or c is None:
                continue
            t = float(times[i])
            near = min(places, key=lambda q: (q.get("rx", q["x"]) - c["x"]) ** 2 + (q.get("ry", q["y"]) - c["y"]) ** 2) if places else None
            where = f" {place_label(near['name'])}" if near else ""
            landed = [e for e in nades if e["player"] == int(pid) and e["type"] == c["type"] and t < e["t"] <= t + 3.0]
            hit = any(np.hypot(e["x"] - c["x"], e["y"] - c["y"]) <= NADE_HIT_M * UNITS_PER_M for e in landed)
            calls.append({"t": round(t, 2), "kind": "nade", "text": f"{names.get(int(pid), pid)} {NADE_VERB[c['type']]}{where}",
                          "p": round(float(c["p"]), 3), "hit": hit, "player": int(pid)})

    # Duels: closest enemies within range, favourite at 65%+, once per pair per 5 s.
    kill, death = pred.get("kill") or {}, pred.get("death") or {}
    if kill and death:
        P = r["players"]
        ids = [pid for pid in P if pid in kill]
        last_call: dict[tuple, float] = {}
        for i in range(0, len(times), 2):
            if not live[i]:
                continue
            alive = [pid for pid in ids if P[pid]["alive"][i]]
            busy: set[str] = set()
            for a_ in sorted(alive, key=lambda q: -kill[q][i]):
                if a_ in busy:
                    continue
                foes = [b for b in alive if r["sides"].get(b) != r["sides"].get(a_) and b not in busy]
                if not foes:
                    continue
                d = {b: np.hypot(P[a_]["x"][i] - P[b]["x"][i], P[a_]["y"][i] - P[b]["y"][i]) for b in foes}
                b = min(d, key=d.get)
                if d[b] > DUEL_RANGE:
                    continue
                key = tuple(sorted((a_, b)))
                t = float(times[i])
                if t - last_call.get(key, -99) < HORIZON:
                    continue
                ka = kill[a_][i] + death[b][i]
                kb = kill[b][i] + death[a_][i]
                if max(ka, kb) < 0.45:
                    continue
                pa = ka / (ka + kb)
                fav, dog = (a_, b) if pa >= 0.5 else (b, a_)
                pf = max(pa, 1 - pa)
                if pf < DUEL_CALL:
                    continue
                last_call[key] = t
                busy.update((a_, b))
                won = any(e["attacker"] == int(fav) and e["victim"] == int(dog) and t < e["t"] <= t + HORIZON for e in kills)
                lost = any(e["attacker"] == int(dog) and e["victim"] == int(fav) and t < e["t"] <= t + HORIZON for e in kills)
                calls.append({"t": round(t, 2), "kind": "duel",
                              "text": f"{names.get(int(fav), fav)} beats {names.get(int(dog), dog)}",
                              "p": round(float(pf), 3), "hit": True if won else False if lost else None, "player": int(fav)})
    calls.sort(key=lambda c: c["t"])
    return calls


def economy(r: dict) -> dict:
    times = np.array(r["frames"]["time"])
    i = min(len(times) - 1, int(np.searchsorted(times, 0.0)))
    out = {}
    for side in ("CT", "T"):
        money = eq = 0
        richest = 0
        for pid, s in r["players"].items():
            if r["sides"].get(pid) != side:
                continue
            money += int(s["money"][i])
            richest = max(richest, int(s["money"][i]) + item(int(s["primary"][i]))[2])
            eq += item(int(s["primary"][i]))[2]
            if s["armor"][i] > 0:
                eq += 1000 if s["helmet"][i] else 650
            eq += sum(s["util"][g][i] * {"smoke": 300, "flash": 200, "molotov": 450, "he": 300, "decoy": 50}[g]
                      for g in s["util"])
            if side == "CT" and s["kit"][i]:
                eq += 400
        pistol = richest <= 1000 and eq <= 5 * 1000
        buy = "pistol" if pistol else "eco" if eq < 5000 else "force" if eq < 18000 else "full"
        out[side] = {"money": money, "equipment": int(eq), "buy": buy}
    return out


def clutch(r: dict) -> dict | None:
    """The first moment one side is down to a single player against one to three opponents (a 1v4 or 1v5
    is almost always a lost round, so it is not shown as a clutch)."""
    times = np.array(r["frames"]["time"])
    win = (r.get("pred") or {}).get("win_ct")
    P = r["players"]
    for i in range(len(times)):
        if times[i] < 0:
            continue
        alive = {s: [pid for pid in P if r["sides"].get(pid) == s and P[pid]["alive"][i]] for s in ("CT", "T")}
        for s, o in (("CT", "T"), ("T", "CT")):
            if len(alive[s]) == 1 and 1 <= len(alive[o]) <= 3:
                p = win[i] if win else 0.5
                return {"player": int(alive[s][0]), "vs": len(alive[o]), "t": round(float(times[i]), 2),
                        "p_start": round(float(p if s == "CT" else 1 - p), 3), "won": r["winner"] == s}
    return None


def side_team(r: dict, side: str, team_of: dict) -> str | None:
    """Which team played `side` this round: the majority of that side's players (robust to a stray sub)."""
    teams = [team_of[pid] for pid, sd in r["sides"].items() if sd == side and pid in team_of]
    return max(set(teams), key=teams.count) if teams else None


def add_insights(m: dict, meta: dict) -> None:
    names = {p["id"]: p["name"] for p in m["players"]}
    places = meta.get("places", [])
    team_of = {str(p["id"]): p["team"] for p in m["players"]}
    extra = {p["id"]: {"opening_kills": 0, "opening_deaths": 0, "multi_kills": 0, "clutches": 0, "clutches_won": 0}
             for p in m["players"]}
    card = {"calls": 0, "hits": 0, "by_kind": {}}
    final = {"team1": 0, "team2": 0}
    for ri, r in enumerate(m["rounds"]):
        r["economy"] = economy(r)
        win = (r.get("pred") or {}).get("win_ct")
        times = np.array(r["frames"]["time"])
        if win:
            r["pre_win_ct"] = round(float(win[min(len(win) - 1, int(np.searchsorted(times, 0.0)))]), 3)
        r["calls"] = round_calls(r, names, places)
        for c in r["calls"]:
            if c["hit"] is None:
                continue
            k = card["by_kind"].setdefault(c["kind"], {"calls": 0, "hits": 0})
            k["calls"] += 1
            card["calls"] += 1
            if c["hit"]:
                k["hits"] += 1
                card["hits"] += 1
        r["clutch"] = clutch(r)
        if r["clutch"]:
            extra[r["clutch"]["player"]]["clutches"] += 1
            extra[r["clutch"]["player"]]["clutches_won"] += int(r["clutch"]["won"])
        kills = sorted((e for e in r["events"] if e["type"] == "kill" and e["t"] >= 0), key=lambda e: e["t"])
        if kills:
            k0 = kills[0]
            if k0["attacker"] in extra and k0["attacker"] != k0["victim"]:
                extra[k0["attacker"]]["opening_kills"] += 1
            if k0["victim"] in extra:
                extra[k0["victim"]]["opening_deaths"] += 1
        per = {}
        for e in kills:
            a = e["attacker"]
            if a is not None and a != e["victim"] and r["sides"].get(str(a)) != r["sides"].get(str(e["victim"])):
                per[a] = per.get(a, 0) + 1
        for a, n in per.items():
            if n >= 3 and a in extra:
                extra[a]["multi_kills"] += 1
        winner_team = side_team(r, r["winner"], team_of)
        if winner_team:
            final[winner_team] += 1
    # The real scoreboard: the dataset can start mid-match, so take the in-game score of the last round.
    if m["rounds"]:
        last = m["rounds"][-1]
        ct_team = side_team(last, "CT", team_of)
        if ct_team:
            t_team = "team2" if ct_team == "team1" else "team1"
            final = {ct_team: last["score"]["ct"] + (last["winner"] == "CT"), t_team: last["score"]["t"] + (last["winner"] == "T")}
    for s in m["stats"]:
        s.update(extra.get(s["id"], {}))
    m["scorecard"] = card
    m["final"] = final
