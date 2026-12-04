"""Download per-match game state and events for every match (no video).

Usage: python -m ghost.tactical.fetch_labels --meta data/meta --out data/tactical/labels [--parallel 4]
Writes <out>/<match_id>/{states,events}.parquet and <out>/matches.parquet.
"""

from __future__ import annotations

import argparse
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pandas as pd
from huggingface_hub import hf_hub_download

REPO = "ArnieRamesh/CounterStrike-Dataset"


def fetch(mid: str, map_name: str, out: Path) -> str:
    d = out / mid
    d.mkdir(parents=True, exist_ok=True)
    for name in ("states.parquet", "events.parquet"):
        if (d / name).exists():
            continue
        for attempt in range(5):
            try:
                f = hf_hub_download(REPO, f"labels/map={map_name}/match={mid}/{name}", repo_type="dataset")
                shutil.copy(f, d / f"{name}.tmp")
                (d / f"{name}.tmp").rename(d / name)
                Path(f).unlink(missing_ok=True)  # do not keep a second copy in the HF cache
                break
            except Exception as e:  # noqa: BLE001
                print(f"retry {mid} {name}: {e!r}", flush=True)
                time.sleep(5 * (attempt + 1))
    return mid


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--meta", default="data/meta")
    ap.add_argument("--out", default="data/tactical/labels")
    ap.add_argument("--parallel", type=int, default=4)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    m = pd.read_parquet(Path(args.meta) / "matches.parquet")
    splits = pd.concat([pd.read_parquet(Path(args.meta) / f"{s}.parquet") for s in ("train", "val", "test")])
    m = m.merge(splits[["match_id", "split"]], on="match_id")
    m.to_parquet(out / "matches.parquet")
    with ThreadPoolExecutor(args.parallel) as ex:
        for i, mid in enumerate(ex.map(lambda r: fetch(r.match_id, r.map, out), m.itertuples())):
            if i % 20 == 0:
                print(f"{i + 1}/{len(m)} {mid}", flush=True)
    print("done", flush=True)


if __name__ == "__main__":
    main()
