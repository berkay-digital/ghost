"""Pull the metrics JSON that ghost.evaluate prints at the end of its log."""

import json
import sys
from pathlib import Path

text = Path(sys.argv[1]).read_text()
start = text.index("\n{") + 1
metrics = json.loads(text[start:])
Path(sys.argv[2]).write_text(json.dumps(metrics, indent=1))
print("wrote", sys.argv[2], metrics["clips"], "clips", metrics["steps"], "steps")
