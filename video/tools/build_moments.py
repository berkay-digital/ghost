"""Export footage + HUD data for each moment in moments.json and build its composition.

Usage: python video/tools/build_moments.py [ID ...]   (default: all moments whose footage is present)
"""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PY = str(ROOT / ".venv" / "bin" / "python")
PROJ = ROOT / "video" / "ghost-film"
RES = ROOT / "runs" / "v1" / "results"
RAW = ROOT / "data" / "raw" / "clips"
EVENTS = ROOT / "data" / "meta" / "events"

moments = json.loads((Path(__file__).parent / "moments.json").read_text())
want = set(sys.argv[1:])
for m in moments:
    if want and m["id"] not in want:
        continue
    key = m["key"]
    if not (RAW / f"{key}.rgb.mp4").exists():
        print(f"{m['id']}: footage not fetched yet, skipping")
        continue
    mid = key.split("__")[0].removeprefix("match_")
    subprocess.run([PY, "-m", "ghost.hud", "--clip", str(RES / "test" / key), "--preds", str(RES / "eval" / "preds" / f"{key}.npz"),
                    "--raw", str(RAW / key), "--events", str(EVENTS / f"{mid}.parquet"),
                    "--start", str(m["start"]), "--end", str(m["end"]), "--out", str(PROJ / "assets" / "moments" / m["id"])],
                   check=True, cwd=ROOT)
    cmd = [PY, str(Path(__file__).parent / "build_moment.py"), "--project", str(PROJ), "--id", m["id"],
           "--moment", f"assets/moments/{m['id']}", "--subtitle", m["subtitle"]]
    if "freeze_abs" in m:
        cmd += ["--freeze-at", f"{m['freeze_abs'] - m['start']:.3f}", "--freeze-hold", str(m["hold"])]
    subprocess.run(cmd, check=True)
