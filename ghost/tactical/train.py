"""Train and evaluate the tactical models on the feature tables from dataset.py (CPU, LightGBM).

  python -m ghost.tactical.train --feats data/tactical/feats --out runs/tactical

Every model trains on train matches, early-stops on val matches and is scored on the 42 held-out
test matches next to a simple baseline, so the numbers say how much the model adds.
"""

from __future__ import annotations

import argparse
import json
import pickle
import time
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score
from sklearn.neighbors import KDTree

from ghost.tactical.dataset import GHOST_S, NADES
from ghost.tactical.features import MAPS

ID_COLS = ["match", "round", "frame", "split", "pid", "t_plant"]
G_JOIN = ["ct_alive", "t_alive", "ct_hp", "t_hp", "bomb_carried", "smokes_a", "smokes_b", "fires", "kills_so_far",
          "ct_eq", "t_eq"]
SEED = 7
UNITS_PER_M = 39.37  # Source 2 units: 1 unit = 1 inch


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def load(feats: Path, kind: str) -> pd.DataFrame:
    df = pd.concat([pd.read_parquet(f) for f in sorted(feats.glob(f"*.{kind}.parquet"))], ignore_index=True)
    for c in df.columns:
        if df[c].dtype == np.float64:
            df[c] = df[c].astype(np.float32)
    return df


def gbm(objective: str, **kw) -> dict:
    p = {"objective": objective, "learning_rate": 0.05, "num_leaves": 63, "min_child_samples": 200,
         "subsample": 0.8, "subsample_freq": 1, "colsample_bytree": 0.8, "reg_lambda": 1.0, "n_estimators": 2000,
         "random_state": SEED, "verbose": -1, "n_jobs": 10}
    p.update(kw)
    return p


def fit(params: dict, Xtr, ytr, Xva, yva, cls=lgb.LGBMClassifier):
    m = cls(**params)
    m.fit(Xtr, ytr, eval_set=[(Xva, yva)], callbacks=[lgb.early_stopping(100, verbose=False)])
    return m


def prob_metrics(y, p) -> dict:
    p = np.clip(p, 1e-4, 1 - 1e-4)
    return {"auc": round(float(roc_auc_score(y, p)), 4), "logloss": round(float(log_loss(y, p)), 4),
            "brier": round(float(brier_score_loss(y, p)), 4), "n": int(len(y))}


def calibration(y, p, bins=10) -> list:
    edges = np.linspace(0, 1, bins + 1)
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (p >= lo) & (p < hi if hi < 1 else p <= hi)
        if m.sum() >= 50:
            out.append({"bin": f"{lo:.1f}-{hi:.1f}", "pred": round(float(p[m].mean()), 3), "actual": round(float(y[m].mean()), 3),
                        "n": int(m.sum())})
    return out


def calibrate(name: str, p_val, y_val, out: Path):
    """Isotonic map from raw to calibrated probability, fit on val matches; saved as a lookup table
    (predict.py applies it with np.interp)."""
    iso = IsotonicRegression(out_of_bounds="clip", y_min=0.002, y_max=0.998).fit(p_val, y_val)
    # Isotonic fits are step functions, which make live curves jump between a few plateaus.
    # Smooth them with a moving average (still monotone) on a fine grid.
    grid = np.linspace(0, 1, 401)
    k = 21
    yv = np.convolve(np.pad(iso.predict(grid), k // 2, mode="edge"), np.ones(k) / k, mode="valid")
    path = out / "calibration.json"
    cal = json.loads(path.read_text()) if path.exists() else {}
    cal[name] = {"x": [round(float(v), 5) for v in grid], "y": [round(float(v), 5) for v in yv]}
    path.write_text(json.dumps(cal))
    return lambda p: np.interp(p, cal[name]["x"], cal[name]["y"])


# Rows within a round are near-duplicates, so trees overfit fast: keep them small and well fed.
SMALL = {"num_leaves": 15, "min_child_samples": 1500, "learning_rate": 0.03, "colsample_bytree": 0.7}


def train_win(G: pd.DataFrame, feats: list[str], out: Path) -> dict:
    tr, va, te = (G[G.split == s] for s in ("train", "val", "test"))
    mono = {"ct_alive": 1, "t_alive": -1, "ct_hp": 1, "t_hp": -1, "ct_form_sum": 1, "t_form_sum": -1}
    params = gbm("binary", monotone_constraints=[mono.get(f, 0) for f in feats], monotone_constraints_method="advanced", **SMALL)
    m = fit(params, tr[feats], tr.y_win, va[feats], va.y_win)
    m.booster_.save_model(out / "win.txt")
    cal = calibrate("win", m.predict_proba(va[feats])[:, 1], va.y_win.to_numpy(), out)
    p = cal(m.predict_proba(te[feats])[:, 1])
    y = te.y_win.to_numpy()
    # Baseline: what a scoreboard tells you (players alive, bomb planted, time).
    base_f = ["ct_alive", "t_alive", "planted", "t"]
    lr = LogisticRegression(max_iter=1000).fit(tr[base_f], tr.y_win)
    pb = lr.predict_proba(te[base_f])[:, 1]
    res = {"model": prob_metrics(y, p), "baseline_alive_bomb_time": prob_metrics(y, pb),
           "prior": prob_metrics(y, np.full(len(y), tr.y_win.mean())), "trees": int(m.best_iteration_),
           "calibration": calibration(y, p)}
    # Calling the round winner at fixed moments of the round.
    by_t = {}
    for sec in (0, 15, 30, 45, 60, 75):
        sel = (te.t.to_numpy() >= sec) & (te.t.to_numpy() < sec + 0.5)
        if sel.sum() > 50:
            by_t[f"{sec}s"] = {"model_acc": round(float(((p[sel] > 0.5) == y[sel]).mean()), 3),
                               "baseline_acc": round(float(((pb[sel] > 0.5) == y[sel]).mean()), 3), "n": int(sel.sum())}
    res["winner_called_at"] = by_t
    imp = sorted(zip(feats, m.booster_.feature_importance("gain")), key=lambda x: -x[1])[:15]
    res["top_features"] = [f for f, _ in imp]
    te_pred = te[["match", "round", "frame"]].assign(p=p)
    te_pred.to_parquet(out / "win_test_pred.parquet")
    return res


def train_site(G: pd.DataFrame, feats: list[str], out: Path) -> dict:
    S = G[G.y_site_a.notna() & (G.planted == 0)]
    tr, va, te = (S[S.split == s] for s in ("train", "val", "test"))
    m = fit(gbm("binary", **SMALL), tr[feats], tr.y_site_a, va[feats], va.y_site_a)
    m.booster_.save_model(out / "site.txt")
    cal = calibrate("site", m.predict_proba(va[feats])[:, 1], va.y_site_a.to_numpy(), out)
    p = cal(m.predict_proba(te[feats])[:, 1])
    y = te.y_site_a.to_numpy()
    prior = tr.groupby("map")["y_site_a"].mean()
    pb = te["map"].map(prior).fillna(0.5).to_numpy()
    res = {"model": prob_metrics(y, p), "map_prior": prob_metrics(y, pb), "trees": int(m.best_iteration_)}
    before = (te.t_plant - te.t).to_numpy()
    acc = {}
    for lo, hi in ((30, 999), (15, 30), (5, 15), (0, 5)):
        sel = (before >= lo) & (before < hi)
        if sel.sum() > 50:
            conf = np.abs(p[sel] - 0.5) >= 0.2  # what the app shows (>= 70% one way)
            acc[f"{lo}-{hi}s before plant"] = {
                "acc": round(float(((p[sel] > 0.5) == y[sel]).mean()), 3),
                "prior_acc": round(float(((pb[sel] > 0.5) == y[sel]).mean()), 3),
                "shown_share": round(float(conf.mean()), 3),
                "acc_when_shown": round(float(((p[sel][conf] > 0.5) == y[sel][conf]).mean()), 3) if conf.any() else None,
                "n": int(sel.sum())}
    res["by_time_before_plant"] = acc
    return res


def train_player_binary(P: pd.DataFrame, feats: list[str], target: str, out: Path, name: str) -> dict:
    tr, va, te = (P[P.split == s] for s in ("train", "val", "test"))
    tr = tr.sample(min(len(tr), 3_000_000), random_state=SEED)
    m = fit(gbm("binary", num_leaves=31, min_child_samples=1000), tr[feats], tr[target], va[feats], va[target])
    m.booster_.save_model(out / f"{name}.txt")
    cal = calibrate(name, m.predict_proba(va[feats])[:, 1], va[target].to_numpy(), out)
    p = cal(m.predict_proba(te[feats])[:, 1])
    y = te[target].to_numpy()
    base = -te.enemy_min.to_numpy()  # closest to an enemy
    res = {"model": prob_metrics(y, p), "baseline_closest_to_enemy_auc": round(float(roc_auc_score(y, base)), 4),
           "trees": int(m.best_iteration_), "calibration": calibration(y, p)}
    # When someone does die (or kill) in the next 5 s, is that player the one we flagged as most likely?
    d = te[["match", "round", "frame"]].assign(p=p, b=base, y=y)
    hit_m = hit_b = n = 0
    for _, g in d.groupby(["match", "round", "frame"], sort=False):
        if g.y.sum() == 0 or len(g) < 2:
            continue
        n += 1
        hit_m += g.y.iloc[int(np.argmax(g.p.to_numpy()))]
        hit_b += g.y.iloc[int(np.argmax(g.b.to_numpy()))]
    res["top_pick_hit"] = {"model": round(hit_m / max(n, 1), 3), "baseline": round(hit_b / max(n, 1), 3),
                           "chance": round(float(d.groupby(["match", "round", "frame"]).y.mean().loc[lambda s: s > 0].mean()), 3),
                           "n": n}
    return res


def train_ghost(P: pd.DataFrame, feats: list[str], out: Path) -> dict:
    res = {}
    for mi, map_name in enumerate(MAPS):
        D = P[P["map"] == mi]
        if not len(D):
            continue
        tr, va, te = (D[D.split == s] for s in ("train", "val", "test"))
        tr = tr.sample(min(len(tr), 300_000), random_state=SEED)
        r = {}
        for k in GHOST_S:
            ok_tr, ok_va, ok_te = (d[f"fx{k}"].notna() for d in (tr, va, te))
            pred = {}
            for a in "xy":
                tgt = lambda d: d[f"f{a}{k}"] - d[a]  # noqa: E731
                m = fit(gbm("huber", alpha=60.0, learning_rate=0.1, n_estimators=400), tr[ok_tr][feats], tgt(tr[ok_tr]),
                        va[ok_va][feats], tgt(va[ok_va]), cls=lgb.LGBMRegressor)
                m.booster_.save_model(out / f"ghost_{map_name}_{a}{k}.txt")
                pred[a] = m.predict(te[ok_te][feats])
            T = te[ok_te]
            dx, dy = T[f"fx{k}"] - T.x, T[f"fy{k}"] - T.y
            err = np.hypot(pred["x"] - dx, pred["y"] - dy)
            still = np.hypot(dx, dy)
            cv = np.hypot(T.vx * k - dx, T.vy * k - dy)
            moving = T.speed.to_numpy() > 100
            r[f"{k}s"] = {"model_m": round(float(err.median()) / UNITS_PER_M, 2), "stand_still_m": round(float(still.median()) / UNITS_PER_M, 2),
                          "const_velocity_m": round(float(cv.median()) / UNITS_PER_M, 2),
                          "model_m_moving": round(float(np.median(err[moving])) / UNITS_PER_M, 2),
                          "const_velocity_m_moving": round(float(np.median(cv.to_numpy()[moving])) / UNITS_PER_M, 2), "n": int(len(T))}
        res[map_name] = r
        log(f"ghost {map_name}: {r}")
    return res


def train_nade(P: pd.DataFrame, feats: list[str], out: Path, reuse: bool = False) -> dict:
    tr, va, te = (P[P.split == s] for s in ("train", "val", "test"))
    if reuse and (out / "nade.txt").exists():
        b = lgb.Booster(model_file=str(out / "nade.txt"))
        p, trees = b.predict(te[feats]), b.num_trees() // 5
    else:
        tr = tr.sample(min(len(tr), 3_000_000), random_state=SEED)
        m = fit(gbm("multiclass", num_class=5), tr[feats], tr.y_nade, va[feats], va.y_nade)
        m.booster_.save_model(out / "nade.txt")
        p, trees = m.predict_proba(te[feats]), int(m.best_iteration_)
    y = te.y_nade.to_numpy().astype(int)
    res = {"trees": trees}
    for name, c in NADES.items():
        yc = (y == c).astype(int)
        res[name] = {"auc": round(float(roc_auc_score(yc, p[:, c])), 4), "rate": round(float(yc.mean()), 4)}
    # Landing spot: nearest similar throws (same map and grenade, thrower spot and facing) in train matches.
    knn, land = {}, {}
    T = P[(P.split == "train") & (P.y_nade > 0)]
    for (mi, c), g in T.groupby(["map", "y_nade"]):
        key = (int(mi), int(c))
        knn[key] = KDTree(_nade_q(g))
        land[key] = g[["nade_x", "nade_y"]].to_numpy()
    with open(out / "nade_knn.pkl", "wb") as f:
        pickle.dump({"knn": knn, "land": land}, f)
    errs, base = [], []
    Te = te[te.y_nade > 0]
    for (mi, c), g in Te.groupby(["map", "y_nade"]):
        key = (int(mi), int(c))
        if key not in knn:
            continue
        _, idx = knn[key].query(_nade_q(g), k=min(5, len(land[key])))
        guess = np.median(land[key][idx], axis=1)
        errs += list(np.hypot(guess[:, 0] - g.nade_x, guess[:, 1] - g.nade_y))
        # Baseline: the type's most common landing spot for throws from the same place.
        tp = T[(T["map"] == mi) & (T.y_nade == c)].groupby("place")[["nade_x", "nade_y"]].median()
        bg = tp.reindex(g.place).to_numpy()
        base += list(np.hypot(bg[:, 0] - g.nade_x.to_numpy(), bg[:, 1] - g.nade_y.to_numpy()))
    res["landing_median_m"] = round(float(np.median(errs)) / UNITS_PER_M, 2)
    res["landing_within_5m"] = round(float((np.array(errs) < 5 * UNITS_PER_M).mean()), 3)
    res["baseline_place_median_m"] = round(float(np.nanmedian(base)) / UNITS_PER_M, 2)
    return res


def _nade_q(g: pd.DataFrame) -> np.ndarray:
    return np.column_stack([g.x, g.y, g.z, g.cyaw * 400, g.syaw * 400])


def recalibrate(G: pd.DataFrame, g_feats: list[str], feats_dir: Path, out: Path) -> None:
    va = G[G.split == "val"]
    for name, rows, y in (("win", va, "y_win"), ("site", va[va.y_site_a.notna() & (va.planted == 0)], "y_site_a")):
        b = lgb.Booster(model_file=str(out / f"{name}.txt"))
        calibrate(name, b.predict(rows[g_feats]), rows[y].to_numpy(), out)
        log(f"recalibrated {name}")
    feats = json.loads((out / "features.json").read_text())["player"]
    P = load(feats_dir, "p")
    P = P[P.split == "val"].merge(G[["match", "round", "frame", *G_JOIN]], on=["match", "round", "frame"], how="left")
    for name in ("die", "kill"):
        b = lgb.Booster(model_file=str(out / f"{name}.txt"))
        calibrate(name, b.predict(P[feats]), P[f"y_{name}"].to_numpy(), out)
        log(f"recalibrated {name}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--feats", default="data/tactical/feats")
    ap.add_argument("--out", default="runs/tactical")
    ap.add_argument("--recalibrate", action="store_true", help="refit calibration of saved win/site/die/kill models and exit")
    ap.add_argument("--reuse", action="store_true", help="score saved models instead of retraining (nade)")
    ap.add_argument("--only", nargs="*", default=["win", "site", "die", "kill", "ghost", "nade"])
    args = ap.parse_args()
    feats_dir, out = Path(args.feats), Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    metrics_path = out / "metrics.json"
    metrics = json.loads(metrics_path.read_text()) if metrics_path.exists() else {}

    G = load(feats_dir, "g")
    log(f"global rows {len(G):,}")
    g_feats = [c for c in G.columns if c not in ID_COLS and not c.startswith("y_")]
    if args.recalibrate:
        recalibrate(G, g_feats, feats_dir, out)
        return
    if "win" in args.only:
        metrics["win"] = train_win(G, g_feats, out)
        log(f"win: {json.dumps(metrics['win'], default=float)}")
    if "site" in args.only:
        metrics["site"] = train_site(G, g_feats, out)
        log(f"site: {json.dumps(metrics['site'], default=float)}")
    metrics_path.write_text(json.dumps(metrics, indent=1, default=float))

    if set(args.only) & {"die", "kill", "ghost", "nade"}:
        P = load(feats_dir, "p")
        P = P.merge(G[["match", "round", "frame", *G_JOIN]], on=["match", "round", "frame"], how="left")
        log(f"player rows {len(P):,}")
        targets = {"y_die", "y_kill", "y_place", "y_nade", "nade_x", "nade_y"} | {f"f{a}{k}" for k in GHOST_S for a in "xy"}
        p_feats = [c for c in P.columns if c not in ID_COLS and c not in targets]
        (out / "features.json").write_text(json.dumps({"global": g_feats, "player": p_feats}, indent=1))
        for name in ("die", "kill"):
            if name in args.only:
                metrics[name] = train_player_binary(P, p_feats, f"y_{name}", out, name)
                log(f"{name}: {json.dumps(metrics[name], default=float)}")
                metrics_path.write_text(json.dumps(metrics, indent=1, default=float))
        if "nade" in args.only:
            metrics["nade"] = train_nade(P, p_feats, out, reuse=args.reuse)
            log(f"nade: {json.dumps(metrics['nade'], default=float)}")
            metrics_path.write_text(json.dumps(metrics, indent=1, default=float))
        if "ghost" in args.only:
            metrics["ghost"] = train_ghost(P, p_feats, out)
            metrics_path.write_text(json.dumps(metrics, indent=1, default=float))
    log("done")


if __name__ == "__main__":
    main()
