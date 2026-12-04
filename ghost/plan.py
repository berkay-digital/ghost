"""Pick which dataset shards to process, balanced across maps.

Usage: python -m ghost.plan --meta data/meta --train-per-map 22 --val-per-map 1 --test-per-map 2 -o plan.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--meta", default="data/meta")
    ap.add_argument("--train-per-map", type=int, default=22)
    ap.add_argument("--val-per-map", type=int, default=1)
    ap.add_argument("--test-per-map", type=int, default=2)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("-o", "--out", default="plan.json")
    args = ap.parse_args()

    meta = Path(args.meta)
    shards = pd.read_parquet(meta / "shards.parquet")
    splits = pd.concat([pd.read_parquet(meta / f"{s}.parquet") for s in ("train", "val", "test")])
    shards = shards.merge(splits[["match_id", "split"]], on="match_id")
    # Skip the small tail shards; they hold only a round or two.
    shards = shards[shards.rounds >= 4]

    per_map = {"train": args.train_per_map, "val": args.val_per_map, "test": args.test_per_map}
    plan = []
    for (split, map_name), g in shards.groupby(["split", "map"]):
        n = per_map[split]
        # Spread picks over as many matches as possible: one shard per match first.
        g = g.sample(frac=1.0, random_state=args.seed)
        g = g.assign(rank=g.groupby("match_id").cumcount()).sort_values("rank", kind="stable")
        for row in g.head(n).itertuples():
            plan.append({"file": row.file, "split": split, "map": map_name, "bytes": int(row.bytes)})

    # Val first (needed for training evals), then training shards interleaved across maps so a
    # run that starts while prep is still going sees every map early, then test.
    import random

    random.Random(args.seed).shuffle(plan)
    order = {"val": 0, "train": 1, "test": 2}
    plan.sort(key=lambda p: order[p["split"]])
    Path(args.out).write_text(json.dumps(plan, indent=1))
    df = pd.DataFrame(plan)
    print(df.groupby(["split"]).agg(shards=("file", "count"), gb=("bytes", lambda b: b.sum() / 1e9)))


if __name__ == "__main__":
    main()
