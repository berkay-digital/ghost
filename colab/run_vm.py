"""Run on a Colab VM as ONE long `colab exec` cell, started by colab/orchestrate.py.

Reads /content/run.json (uploaded by the orchestrator):
  run          name; checkpoints live in /content/runs/<run>/
  train        argument string for `python -m ghost.train` (without --data/--out/--resume)
  splits       {"train": N shards, "val": N} to download for training
  steps        list of {name, cmd, fatal} run after training (evaluation etc.)
  results      paths (relative to /content) to bundle into /content/results_<run>.tgz

Each VM may be reclaimed at any time, so this resumes: training continues from last.pt, is
skipped when final.pt exists, and a crashed training run restarts from its checkpoint.
"""

import glob
import json
import os
import subprocess
import time
from pathlib import Path

CFG = json.loads(Path("/content/run.json").read_text())
RUN = CFG["run"]
R = Path(f"/content/runs/{RUN}")
RAW = "/content/raw"
ENV = dict(os.environ, PYTHONPATH="/content/src", PYTHONUNBUFFERED="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
           # Loader workers allocate and free hundreds of MB of frames from two threads; without
           # these, glibc keeps that memory in per-thread arenas and RSS creeps until the OOM killer.
           MALLOC_ARENA_MAX="2", MALLOC_MMAP_THRESHOLD_="131072", MALLOC_TRIM_THRESHOLD_="131072")


def status(msg: str) -> None:
    line = f"{time.strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    with open("/content/status.txt", "a") as f:
        f.write(line + "\n")


def spawn(name: str, cmd: str) -> subprocess.Popen:
    status(f"start {name}")
    return subprocess.Popen(f"cd /content/src && exec {cmd} >> /content/{name}.log 2>&1", shell=True, env=ENV)


def clips(split: str) -> int:
    d = Path(RAW) / split
    return sum(1 for p in d.iterdir() if not p.name.startswith(".")) if d.exists() else 0


def wait(p: subprocess.Popen, name: str, fatal: bool = True) -> int:
    last_ckpt = None
    while p.poll() is None:
        time.sleep(20)
        ck = R / "last.pt"
        if ck.exists() and ck.stat().st_mtime != last_ckpt:
            last_ckpt = ck.stat().st_mtime
            status(f"ckpt {int(last_ckpt)}")
        print(".", end="", flush=True)
    if p.returncode == 0:
        status(f"{name} exited 0")
    else:
        status(f"{'FAILED' if fatal else 'warning:'} {name} (exit {p.returncode})")
    return p.returncode


R.mkdir(parents=True, exist_ok=True)
# Join files the orchestrator uploaded in parts.
for mf in glob.glob("/content/up_*.manifest"):
    m = json.loads(Path(mf).read_text())
    dest = Path(m["dest"])
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".joining")
    with open(tmp, "wb") as out:
        for i in range(m["parts"]):
            out.write(Path(f"{m['prefix']}.part{i:03d}").read_bytes())
    if tmp.stat().st_size != m["size"]:
        status(f"FAILED joining {dest}: {tmp.stat().st_size} != {m['size']}")
        raise SystemExit
    os.replace(tmp, dest)
status("setup")
subprocess.run("mkdir -p /content/src && tar -xzf /content/code.tgz -C /content/src && pip install -q av", shell=True, check=True)

if not (R / "final.pt").exists():
    sp = CFG.get("splits", {"train": 60, "val": 2})
    spawn("dl_val", f"python -m ghost.rawdata --plan plan.json --split val --count {sp['val']} --seed 0 --out {RAW} --parallel 2")
    spawn("dl_train", f"python -m ghost.rawdata --plan plan.json --split train --count {sp['train']} --out {RAW} --parallel 4")
    while clips("train") < 100 or clips("val") < 50:
        time.sleep(10)
    status(f"data ready: train {clips('train')} val {clips('val')}")
    for attempt in range(4):  # a crashed run (e.g. a loader worker OOM) restarts from its last checkpoint
        resume = "--resume" if (R / "last.pt").exists() else ""
        p = spawn(f"train_{RUN}", f"python -m ghost.train --data {RAW} --out {R} {CFG['train']} {resume}")
        if wait(p, "train", fatal=False) == 0:
            break
        status(f"train crashed, restart {attempt + 1}")
    else:
        status("FAILED train after restarts")
        raise SystemExit
    status("TRAIN DONE")

if CFG.get("steps"):
    p = spawn("dl_test", f"python -m ghost.rawdata --plan plan.json --split test --out {RAW} --parallel 4")
    wait(p, "dl_test")
    status(f"test ready: {clips('test')} clips")
for s in CFG.get("steps", []):
    cmd = s["cmd"].format(raw=RAW, run=R)
    if wait(spawn(s["name"], cmd), s["name"], fatal=s.get("fatal", True)) and s.get("fatal", True):
        raise SystemExit
    subprocess.run(f"cp /content/{s['name']}.log {R}/ 2>/dev/null", shell=True)
items = " ".join(CFG.get("results", []))
subprocess.run(f"cd /content && tar -czf /content/results_{RUN}.tgz --ignore-failed-read --exclude='*.mp4' {items}", shell=True)
status("ALL DONE")
