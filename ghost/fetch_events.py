"""Download events.parquet for every match in a split of the plan (small files).

Usage: python -m ghost.fetch_events --plan plan.json --split test --out data/meta/events
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
from pathlib import Path

from huggingface_hub import hf_hub_download

REPO = "ArnieRamesh/CounterStrike-Dataset"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--split", default="test")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    seen = set()
    for p in json.loads(Path(args.plan).read_text()):
        if p["split"] != args.split:
            continue
        m = re.match(r"shards/map=([^/]+)/match=([^/]+)/", p["file"])
        map_name, mid = m.groups()
        if mid in seen or (out / f"{mid}.parquet").exists():
            seen.add(mid)
            continue
        seen.add(mid)
        f = hf_hub_download(REPO, f"labels/map={map_name}/match={mid}/events.parquet", repo_type="dataset")
        shutil.copy(f, out / f"{mid}.parquet")
        print("got", mid)


if __name__ == "__main__":
    main()
