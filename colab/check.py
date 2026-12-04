"""Local: pull status and logs from the VM via the contents API (works while the kernel is busy)."""

import subprocess
import sys
import tempfile
from pathlib import Path

files = sys.argv[1:] or ["status.txt", "dl_train.log", "train_v1.log"]
tmp = Path(tempfile.mkdtemp(prefix="ghost-check-"))
for name in files:
    dst = tmp / name
    r = subprocess.run(["colab", "download", "-s", "ghost", f"/content/{name}", str(dst)], capture_output=True, text=True)
    print(f"== {name}")
    if r.returncode or not dst.exists():
        print("  (not available)", (r.stderr or r.stdout).strip()[-200:])
        continue
    lines = dst.read_text(errors="replace").splitlines()
    for line in lines[-6:]:
        print("  " + line[:400])
    if name.startswith("train"):
        vals = [line for line in lines if '"val_' in line]
        for line in vals[-3:]:
            print("  VAL " + line[:400])
    dst.unlink()
tmp.rmdir()
