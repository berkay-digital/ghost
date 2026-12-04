"""Fetch the original files of single clips without downloading whole shards.

Walks a shard's tar headers with HTTP range requests, then downloads only the members
for the wanted sample keys (rgb.mp4, audio.flac, states.npy, actions.npy, metadata.json).

Usage: python -m ghost.fetch_clip --plan plan.json --out data/raw/clips KEY [KEY ...]
Writes <out>/<key>.<member> files.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import httpx2 as httpx  # bundled with huggingface_hub; plain httpx API

REPO = "ArnieRamesh/CounterStrike-Dataset"
URL = "https://huggingface.co/datasets/{repo}/resolve/main/{file}"
WANT = ("rgb.mp4", "audio.flac", "states.npy", "actions.npy", "metadata.json")


def tar_index(client: httpx.Client, url: str) -> list[tuple[str, int, int]]:
    """(name, data_offset, size) for every member, read 512-byte header by header."""
    out = []
    off = 0
    while True:
        r = client.get(url, headers={"Range": f"bytes={off}-{off + 511}"})
        r.raise_for_status()
        h = r.content
        if len(h) < 512 or h == b"\0" * 512:
            break
        name = h[:100].rstrip(b"\0").decode()
        size = int(h[124:136].rstrip(b"\0 ").decode() or "0", 8)
        out.append((name, off + 512, size))
        off += 512 + (size + 511) // 512 * 512
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--plan", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--meta", default="data/meta", help="folder with matches.parquet")
    ap.add_argument("keys", nargs="+")
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    plan = json.loads(Path(args.plan).read_text())
    todo = set(args.keys)
    with httpx.Client(follow_redirects=True, timeout=120) as client:
        by_match: dict[str, list[str]] = {}
        for k in todo:
            mid = re.match(r"match_([0-9a-f]+)__", k).group(1)
            by_match.setdefault(mid, []).append(k)
        for mid, keys in by_match.items():
            shards = [p["file"] for p in plan if f"match={mid}/" in p["file"]]
            if shards:
                map_name = re.search(r"map=([^/]+)", shards[0]).group(1)
            else:
                import pandas as pd

                m = pd.read_parquet(Path(args.meta) / "matches.parquet")
                map_name = m.loc[m.match_id == mid, "map"].iloc[0]
            # Plan shards first, then the match's other shards.
            for i in range(12):
                shards.append(f"shards/map={map_name}/match={mid}/{i:06d}.tar")
            seen = set()
            for f in shards:
                if f in seen or not [k for k in keys if k in todo]:
                    continue
                seen.add(f)
                url = URL.format(repo=REPO, file=f)
                try:
                    idx = tar_index(client, url)
                except httpx.HTTPStatusError:
                    continue
                for name, data_off, size in idx:
                    key, _, kind = name.partition(".")
                    if key in todo and kind in WANT:
                        r = client.get(url, headers={"Range": f"bytes={data_off}-{data_off + size - 1}"})
                        r.raise_for_status()
                        (out / name).write_bytes(r.content)
                        print(f"got {name} ({size / 1e6:.1f} MB) from {f}", flush=True)
                for k in keys:
                    if all((out / f"{k}.{w}").exists() for w in WANT):
                        todo.discard(k)
    if todo:
        raise SystemExit(f"not found: {sorted(todo)}")


if __name__ == "__main__":
    main()
