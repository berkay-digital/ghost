"""Assemble a local eval folder from fetched clips: <out>/test/<key>/{rgb.mp4 link, labels.npz, meta.json}."""

import os
import shutil
import sys
from pathlib import Path

res, raw, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
for key in sys.argv[4:]:
    d = out / "test" / key
    d.mkdir(parents=True, exist_ok=True)
    for name in ("labels.npz", "meta.json"):
        shutil.copy(res / "test" / key / name, d / name)
    link = d / "rgb.mp4"
    if not link.exists():
        os.symlink(raw / f"{key}.rgb.mp4", link)
    print("ok", d)
