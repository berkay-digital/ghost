"""Build the web app's static files: the sample match, the landing-page hero round and the model card.

  python -m ghost.tactical.samples --match 7d74f2bdec --app app/public

The sample comes from a held-out test match, so everything it shows is out-of-sample.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from ghost.tactical.predict import Models, predict_match
from ghost.tactical.replay import build_match


def hero_round(m: dict) -> dict:
    """The most watchable round: big swings, a plant, short enough to loop."""
    best, score = None, -1.0
    for r in m["rounds"]:
        w = np.array(r["pred"]["win_ct"])
        t = np.array(r["frames"]["time"])
        dur = t[-1]
        if dur > 100 or dur < 35:
            continue
        swing = float(np.abs(np.diff(w)).sum())
        planted = any(e["type"] == "planted" for e in r["events"])
        s = swing + (0.5 if planted else 0)
        if s > score:
            best, score = r, s
    h = {k: v for k, v in m.items() if k not in ("rounds", "stats", "turning", "mvp")}
    h["rounds"] = [best]
    h["stats"] = []
    return h


def card(metrics: dict, n_train: int, n_test: int) -> dict:
    w, s, d, g, n = metrics["win"], metrics["site"], metrics.get("die"), metrics.get("ghost"), metrics.get("nade")
    items = [
        {"label": "Round winner at 30 s", "model": f"{round(100 * w['winner_called_at']['30s']['model_acc'])}%",
         "baseline": f"{round(100 * w['winner_called_at']['30s']['baseline_acc'])}%", "baseline_label": "counting players alive"},
        {"label": "Site, 15 to 30 s before plant", "model": f"{round(100 * s['by_time_before_plant']['15-30s before plant']['acc'])}%",
         "baseline": f"{round(100 * s['by_time_before_plant']['15-30s before plant']['prior_acc'])}%", "baseline_label": "map's usual site"},
    ]
    if d:
        items.append({"label": "Next death flagged", "model": f"{round(100 * d['top_pick_hit']['model'])}%",
                      "baseline": f"{round(100 * d['top_pick_hit']['baseline'])}%", "baseline_label": "closest to an enemy"})
    if g:
        e = np.mean([v["3s"]["model_m_moving"] for v in g.values()])
        b = np.mean([v["3s"]["const_velocity_m_moving"] for v in g.values()])
        items.append({"label": "Ghost path error, 3 s ahead", "model": f"{e:.1f} m", "baseline": f"{b:.1f} m",
                      "baseline_label": "straight-line guess"})
    if n:
        items.append({"label": "Grenade landing spot", "model": f"{n['landing_median_m']:.1f} m",
                      "baseline": f"{n['baseline_place_median_m']:.1f} m", "baseline_label": "usual spot from that area"})
    items.append({"label": "Win odds AUC", "model": f"{w['model']['auc']:.2f}", "baseline": f"{w['baseline_alive_bomb_time']['auc']:.2f}",
                  "baseline_label": "players alive, bomb, time"})
    return {"trained_on": n_train, "tested_on": n_test, "items": items}


FEATURE_LABELS = {
    "ct_eq": "CT equipment value", "t_eq": "T equipment value", "ct_armor": "CT players with armour",
    "t_armor": "T players with armour", "ct_alive": "CT players alive", "t_alive": "T players alive",
    "ct_hp": "CT health", "t_hp": "T health", "t_helmets": "T helmets", "ct_helmets": "CT helmets",
    "t_money": "T money", "ct_money": "CT money", "ct_form_max": "CT best player's form", "t_form_max": "T best player's form",
    "ct_form_sum": "CT form", "t_form_sum": "T form", "ct_rifles": "CT rifles", "t_rifles": "T rifles",
    "t_since_plant": "Time since plant", "planted": "Bomb planted", "t": "Round time", "map": "Map",
    "t_near_a": "Ts near A", "t_near_b": "Ts near B", "t_dist_a": "Closest T to A", "t_dist_b": "Closest T to B",
    "ct_near_a": "CTs near A", "ct_near_b": "CTs near B", "ct_dist_a": "Closest CT to A", "ct_dist_b": "Closest CT to B",
    "smokes_a": "Smokes on A", "smokes_b": "Smokes on B", "bomb_carried": "Bomb carried", "min_enemy_dist": "Closest enemies",
    "enemy_min": "Distance to nearest enemy", "enemies_800": "Enemies within 20 m", "enemies_1500": "Enemies within 38 m",
    "hp": "Health", "form": "Player form", "speed": "Speed", "x": "Position x", "y": "Position y", "z": "Height",
    "vx": "Velocity x", "vy": "Velocity y", "place": "Callout", "mates_600": "Teammates within 15 m",
    "mates_alive": "Teammates alive", "enemies_alive": "Enemies alive", "cyaw": "Facing (x)", "syaw": "Facing (y)",
    "smokes": "Smokes held", "flashes": "Flashes held", "mollies": "Molotovs held", "hes": "HE grenades held",
    "kills_so_far": "Kills so far", "dist_a": "Distance to A", "dist_b": "Distance to B", "flashed": "Flashed",
    "sniper": "Has a sniper", "rifle": "Has a rifle", "ct": "Is CT", "t_smoke": "T smokes", "ct_smoke": "CT smokes",
    "t_flash": "T flashes", "ct_flash": "CT flashes", "t_molotov": "T molotovs", "ct_molotov": "CT molotovs",
}


def _importance(models: Path, name: str, top: int = 10) -> list[dict]:
    import lightgbm as lgb

    b = lgb.Booster(model_file=str(models / f"{name}.txt"))
    gain = b.feature_importance("gain")
    total = float(gain.sum()) or 1.0
    pairs = sorted(zip(b.feature_name(), gain), key=lambda x: -x[1])[:top]
    return [{"feature": FEATURE_LABELS.get(f, f.replace("_", " ")), "gain": round(float(g) / total, 4)} for f, g in pairs]


def _cal(rows) -> list[dict] | None:
    return [{"pred": r["pred"], "actual": r["actual"], "n": r["n"]} for r in rows] if rows else None


def report(metrics: dict, matches: pd.DataFrame, models: Path, feats: Path, vision: Path) -> dict:
    w, s, d, k, n, g = (metrics[x] for x in ("win", "site", "die", "kill", "nade", "ghost"))
    G = pd.concat([pd.read_parquet(f, columns=["match", "round"]) for f in sorted(feats.glob("*.g.parquet"))])
    n_player = sum(pd.read_parquet(f, columns=["round"]).shape[0] for f in sorted(feats.glob("*.p.parquet")))
    pct = lambda v: f"{round(100 * v)}%"  # noqa: E731
    ghost3 = lambda key: np.mean([v["3s"][key] for v in g.values()])  # noqa: E731
    out = {
        "data": {"matches": int(len(matches)), "train": int((matches.split == "train").sum()),
                 "val": int((matches.split == "val").sum()), "test": int((matches.split == "test").sum()),
                 "rounds": int(G.drop_duplicates().shape[0]), "maps": sorted(matches["map"].unique().tolist()),
                 "snapshots": int(len(G)), "player_rows": int(n_player)},
        "models": [
            {"key": "win", "name": "Win odds", "question": "Who wins this round, right now?",
             "inputs": ["players alive and their health", "armour, guns, grenades and money", "bomb state and time",
                        "where both teams stand relative to each site", "each player's form so far in the match"],
             "algorithm": "Gradient-boosted trees (LightGBM), monotone in players alive and health, calibrated on held-out matches",
             "metrics": [
                 {"label": "AUC", "model": f"{w['model']['auc']:.2f}", "baseline": f"{w['baseline_alive_bomb_time']['auc']:.2f}",
                  "baseline_label": "players alive, bomb and time"},
                 {"label": "Brier score (lower is better)", "model": f"{w['model']['brier']:.3f}",
                  "baseline": f"{w['baseline_alive_bomb_time']['brier']:.3f}", "baseline_label": "players alive, bomb and time"}],
             "calibration": _cal(w.get("calibration")), "importance": _importance(models, "win"),
             "by_time": [{"label": f"{t} in", "model": v["model_acc"], "baseline": v["baseline_acc"]}
                         for t, v in w["winner_called_at"].items()]},
            {"key": "site", "name": "Site call", "question": "Where will the bomb go down?",
             "inputs": ["T and CT positions near each site", "smokes and fires on each site", "bomb carrier", "time and economy"],
             "algorithm": "Gradient-boosted trees, trained on rounds with a plant, calibrated on held-out matches",
             "metrics": [{"label": "AUC", "model": f"{s['model']['auc']:.2f}", "baseline": f"{s['map_prior']['auc']:.2f}",
                          "baseline_label": "the map's usual site"}],
             "calibration": None, "importance": _importance(models, "site"),
             "by_time": [{"label": t.replace(" before plant", "").replace("30-999s", "30 s+").replace("-", " to ") + " before",
                          "model": v["acc"], "baseline": v["prior_acc"]} for t, v in s["by_time_before_plant"].items()]},
            {"key": "death", "name": "Next death", "question": "Who dies in the next five seconds?",
             "inputs": ["distance to the nearest enemies", "health, armour and gun", "teammates nearby", "flashes", "callout and time"],
             "algorithm": "Gradient-boosted trees per player, calibrated on held-out matches",
             "metrics": [
                 {"label": "AUC", "model": f"{d['model']['auc']:.2f}", "baseline": f"{d['baseline_closest_to_enemy_auc']:.2f}",
                  "baseline_label": "closest to an enemy"},
                 {"label": "Flagged player is the one who dies", "model": pct(d["top_pick_hit"]["model"]),
                  "baseline": pct(d["top_pick_hit"]["baseline"]), "baseline_label": "closest to an enemy"}],
             "calibration": _cal(d.get("calibration")), "importance": _importance(models, "die"), "by_time": None},
            {"key": "kill", "name": "Duels", "question": "Who gets the next kill?",
             "inputs": ["the same player view as next death"],
             "algorithm": "Gradient-boosted trees per player; a duel's favourite combines both players' kill and death odds",
             "metrics": [{"label": "AUC", "model": f"{k['model']['auc']:.2f}", "baseline": f"{k['baseline_closest_to_enemy_auc']:.2f}",
                          "baseline_label": "closest to an enemy"}],
             "calibration": _cal(k.get("calibration")), "importance": _importance(models, "kill"), "by_time": None},
            {"key": "nade", "name": "Next grenade", "question": "What does this player throw in the next three seconds, and where does it land?",
             "inputs": ["position, height and facing", "grenades held", "callout, time and side"],
             "algorithm": "Gradient-boosted trees for the grenade type; the landing spot comes from the five most similar throws in training matches",
             "metrics": [
                 {"label": "Smoke / flash / molotov / HE AUC",
                  "model": " / ".join(f"{n[x]['auc']:.2f}" for x in ("smoke", "flash", "molotov", "he")), "baseline": "0.50",
                  "baseline_label": "guessing"},
                 {"label": "Landing spot, median error", "model": f"{n['landing_median_m']:.1f} m",
                  "baseline": f"{n['baseline_place_median_m']:.1f} m", "baseline_label": "usual spot from that callout"}],
             "calibration": None, "importance": _importance(models, "nade"), "by_time": None},
            {"key": "ghost", "name": "Ghost paths", "question": "Where is each player one, two and three seconds from now?",
             "inputs": ["position, velocity and facing", "callout, side and time", "enemies and teammates nearby"],
             "algorithm": "Gradient-boosted trees per map, one per axis and horizon",
             "metrics": [{"label": "Error at 3 s, moving players", "model": f"{ghost3('model_m_moving'):.1f} m",
                          "baseline": f"{ghost3('const_velocity_m_moving'):.1f} m", "baseline_label": "keep moving in a straight line"},
                         {"label": "Error at 3 s, everyone", "model": f"{ghost3('model_m'):.1f} m",
                          "baseline": f"{ghost3('stand_still_m'):.1f} m", "baseline_label": "standing still"}],
             "calibration": None, "importance": None,
             "by_time": [{"label": h, "model": float(np.mean([v[h]["model_m_moving"] for v in g.values()])),
                          "baseline": float(np.mean([v[h]["const_velocity_m_moving"] for v in g.values()]))} for h in ("1s", "2s", "3s")]},
        ],
    }
    try:
        v2 = json.loads((vision / "runs/v2/eval/summary.json").read_text())
        v1 = json.loads((vision / "runs/v1/eval_ablations/summary.json").read_text())
        f = lambda v: f"{v:.2f}"  # noqa: E731
        rows = [
            ("Shot in the next 0.5 s (AUROC)", "fire500_auroc", f),
            ("Shots called 125 ms ahead", "shot_called_125ms_before", pct),
            ("Aim error 250 ms ahead (no-move guess 7.7°)", "aim250_l1", lambda v: f"{v:.1f}°"),
        ]
        out["vision"] = {
            "summary": "A separate experiment: a vision model that watches a player's screen and predicts their next shot and aim. "
                       "The second version really reads the screen (black it out and its shot calls vanish), and it calls more "
                       "shots before they happen, but neither version predicts aim better than assuming the crosshair stays still.",
            "rows": [{"label": lab, "v1": fn(v1["normal"][key]), "v1_hidden": fn(v1["hide_prev"][key]),
                      "v2": fn(v2["normal"][key]), "v2_black": fn(v2["black"][key])} for lab, key, fn in rows]
            + [{"label": "Flick direction from a calm aim", "v1": pct(v1["normal"]["flick_from_calm"]["dir_acc"]),
                "v1_hidden": pct(v1["hide_prev"]["flick_from_calm"]["dir_acc"]), "v2": pct(v2["normal"]["flick_from_calm"]["dir_acc"]),
                "v2_black": pct(v2["black"]["flick_from_calm"]["dir_acc"])}],
        }
    except FileNotFoundError:
        out["vision"] = None
    files = sorted(models.glob("*"))
    size = lambda paths: round(sum(p.stat().st_size for p in paths) / 1e6, 1)  # noqa: E731
    out["files"] = [
        {"name": "win.txt", "size_mb": size([models / "win.txt"]), "description": "Win odds model (LightGBM text format)"},
        {"name": "site.txt", "size_mb": size([models / "site.txt"]), "description": "Site call model"},
        {"name": "die.txt", "size_mb": size([models / "die.txt"]), "description": "Next death model"},
        {"name": "kill.txt", "size_mb": size([models / "kill.txt"]), "description": "Next kill model, used for duel odds"},
        {"name": "nade.txt", "size_mb": size([models / "nade.txt"]), "description": "Next grenade type model"},
        {"name": "nade_knn.pkl", "size_mb": size([models / "nade_knn.pkl"]), "description": "Landing spots of training throws, for grenade landing lookups"},
        {"name": "ghost_<map>_<axis><seconds>.txt", "size_mb": size([f for f in files if f.name.startswith("ghost_")]),
         "description": "Ghost path models, 6 per map (48 files)"},
        {"name": "calibration.json", "size_mb": size([models / "calibration.json"]), "description": "Probability calibration tables"},
        {"name": "features.json", "size_mb": size([models / "features.json"]), "description": "Feature lists the models expect"},
    ]
    return out


def sample_info(sid: str, m: dict) -> dict:
    names = {p["id"]: p["name"] for p in m["players"]}
    top = max(m.get("turning") or [], key=lambda s: abs(s["delta"]), default=None)
    upsets = sum(1 for r in m["rounds"] if r.get("pre_win_ct") is not None
                 and (r["pre_win_ct"] >= 0.6 and r["winner"] == "T" or r["pre_win_ct"] <= 0.4 and r["winner"] == "CT"))
    return {"id": sid, "map": m["map"], "rounds": len(m["rounds"]), "score": m["final"], "mvp": names.get(m["mvp"], ""),
            "top_swing": {"round": top["round"], "label": top["label"], "delta": top["delta"]} if top else None,
            "scorecard": m["scorecard"], "upsets": upsets}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="data/tactical/labels")
    ap.add_argument("--maps", default="data/tactical/maps")
    ap.add_argument("--models", default="runs/tactical")
    ap.add_argument("--feats", default="data/tactical/feats")
    ap.add_argument("--vision", default="runs/v2/results", help="unpacked vision results (for the report)")
    ap.add_argument("--hero", default="7d74f2bdec", help="test match whose best round loops on the landing page")
    ap.add_argument("--app", default="app/public")
    args = ap.parse_args()
    app = Path(args.app)
    (app / "samples").mkdir(parents=True, exist_ok=True)
    (app / "models").mkdir(parents=True, exist_ok=True)
    matches = pd.read_parquet(Path(args.labels) / "matches.parquet")
    test = matches[matches.split == "test"]
    # One sample per map: the held-out match with the most rounds.
    picks = test.sort_values("num_rounds", ascending=False).groupby("map").head(1).sort_values("map")
    models = Models(Path(args.models))
    index = []
    for row in picks.itertuples():
        meta = json.loads((Path(args.maps) / f"{row.map}.json").read_text())
        d = Path(args.labels) / row.match_id
        m = build_match(pd.read_parquet(d / "states.parquet"), pd.read_parquet(d / "events.parquet"), row.map,
                        places=[p["name"] for p in meta["places"]])
        m = predict_match(m, meta, models)
        sid = row.map.removeprefix("de_")
        m["id"] = sid
        (app / "samples" / f"{sid}.json").write_text(json.dumps(m, separators=(",", ":")))
        index.append(sample_info(sid, m))
        if row.match_id == args.hero:
            (app / "samples" / "hero.json").write_text(json.dumps(hero_round(m), separators=(",", ":")))
        print(f"{sid}: {len(m['rounds'])} rounds, calls {m['scorecard']['hits']}/{m['scorecard']['calls']}", flush=True)
    (app / "samples" / "index.json").write_text(json.dumps(index, indent=1))
    metrics = json.loads((Path(args.models) / "metrics.json").read_text())
    (app / "models" / "card.json").write_text(json.dumps(card(metrics, int((matches.split == "train").sum()),
                                                                int((matches.split == "test").sum())), indent=1))
    (app / "models" / "report.json").write_text(json.dumps(
        report(metrics, matches, Path(args.models), Path(args.feats), Path(args.vision)), indent=1))
    print("wrote index.json, card.json, report.json")


if __name__ == "__main__":
    main()
