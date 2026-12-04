"""Local orchestrator: keep a Colab GPU VM working on a run until it is done.

Run detached with the colab CLI's Python (it reuses the CLI's login):
  setsid -f python3 colab/orchestrate.py \
      --config colab/runs/v2.json --code runs/code.tgz >> runs/orchestrate.log 2>&1

The run config (JSON) names the run, the training command and the evaluation steps; it is
uploaded as /content/run.json and executed by colab/run_vm.py.

Loop, bounded by --max-hours and --budget (compute units):
  - no live VM: get one (L4 first), upload code, config and checkpoints (in 16 MB parts),
    start run_vm.py as one long cell with a client that stays attached,
  - every minute: keep-alive ping; if the client drops, attach a tiny queued cell instead
    (Colab reclaims a VM ~20 min after the last client leaves, even while it is busy),
  - every few minutes: read /content/status.txt, copy new checkpoints and merge the training log,
  - "TRAIN DONE": copy final.pt; "ALL DONE": copy the results, stop the VM, exit.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urljoin

from colab_cli.client import TUN_ENDPOINT
from colab_cli.common import state

ROOT = Path(__file__).resolve().parent.parent
NAME = "ghost"
MAX_RATE = {"L4": 3.0, "G4": 8.0, "A100": 10.0}  # compute units per hour we accept per GPU type
PART = 16 << 20  # one upload request through Colab's proxy fails for big files; send 16 MB parts


def log(msg: str) -> None:
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def colab(*args: str, timeout: float = 900) -> subprocess.CompletedProcess:
    return subprocess.run(["colab", *args], capture_output=True, text=True, timeout=timeout)


def live_endpoint() -> str | None:
    s = state.store.get(NAME)
    if s is None:
        return None
    try:
        endpoints = {a.endpoint for a in state.client.list_assignments()}
    except Exception as e:  # noqa: BLE001 - network blip: assume alive, check again later
        log(f"list_assignments failed: {e!r}")
        return s.endpoint
    if s.endpoint not in endpoints:
        colab("sessions")  # prunes the dead local entry
        return None
    return s.endpoint


def balance_and_rate() -> tuple[float, float]:
    info = state.client.get_consumption_user_info()
    return info.paid_compute_units_balance, info.consumption_rate_hourly


def new_vm(allowed: list[str]) -> str | None:
    for gpu in allowed:
        r = colab("new", "-s", NAME, "--gpu", gpu)
        if r.returncode == 0 and "READY" in r.stdout + r.stderr:
            return gpu
    return None


def attach_client(script: str) -> subprocess.Popen:
    """A `colab exec` with no idle limit that stays connected to the kernel."""
    out = open(ROOT / "runs" / "vm_client.log", "a")
    return subprocess.Popen(["colab", "exec", "-s", NAME, "--timeout", "0", "-f", str(ROOT / "colab" / script)],
                            stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)


def upload_parts(path: Path, dest: str) -> bool:
    """Upload `path` in parts as /content/up_<tag>.partNNN plus a JSON manifest naming the
    destination; run_vm.py joins them."""
    tag = dest.strip("/").replace("/", "_")
    data = path.read_bytes()
    n = (len(data) + PART - 1) // PART
    with tempfile.TemporaryDirectory() as d:
        for i in range(n):
            p = Path(d) / f"up_{tag}.part{i:03d}"
            p.write_bytes(data[i * PART:(i + 1) * PART])
            for attempt in range(4):
                r = colab("upload", "-s", NAME, str(p), f"/content/{p.name}", timeout=600)
                if r.returncode == 0:
                    break
                log(f"part {i} attempt {attempt + 1} failed: {(r.stderr or r.stdout)[-200:]}")
                time.sleep(5)
            else:
                return False
            p.unlink()
        m = Path(d) / f"up_{tag}.manifest"
        m.write_text(json.dumps({"parts": n, "size": len(data), "prefix": f"/content/up_{tag}", "dest": dest}))
        return colab("upload", "-s", NAME, str(m), f"/content/{m.name}").returncode == 0


def pull(remote: str, local: Path) -> bool:
    tmp = local.with_name(local.name + ".part")
    r = colab("download", "-s", NAME, remote, str(tmp), timeout=1800)
    if r.returncode or not tmp.exists():
        tmp.unlink(missing_ok=True)
        return False
    os.replace(tmp, local)
    return True


def merge_log(new: Path, local: Path) -> None:
    """Training logs restart on each VM; keep every record, one per (step, kind)."""
    recs = {}
    for p in (local, new):
        if p.exists():
            for line in p.read_text().splitlines():
                try:
                    r = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = "val" if any(k.startswith("val_") for k in r) else "oom" if "oom" in r else "train"
                recs[(r.get("step", 0), kind)] = line
    local.write_text("\n".join(recs[k] for k in sorted(recs)) + "\n")


def read_status() -> list[str]:
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "status.txt"
        r = colab("download", "-s", NAME, "/content/status.txt", str(p))
        return p.read_text().splitlines() if r.returncode == 0 and p.exists() else []


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True, help="run config JSON (see colab/runs/)")
    ap.add_argument("--code", required=True, help="code bundle to upload")
    ap.add_argument("--max-hours", type=float, default=12)
    ap.add_argument("--budget", type=float, default=25, help="max compute units this orchestrator may spend")
    ap.add_argument("--adopt", action="store_true", help="keep a VM that is already running this job")
    args = ap.parse_args()

    cfg = json.loads(Path(args.config).read_text())
    run = cfg["run"]
    runs = ROOT / "runs" / run
    runs.mkdir(parents=True, exist_ok=True)
    remote = f"/content/runs/{run}"
    deadline = time.time() + args.max_hours * 3600
    start_balance, _ = balance_and_rate()
    log(f"start {run}: balance {start_balance:.2f}, budget {args.budget}")
    allowed = ["L4", "G4", "A100"]
    last_ping = last_check = 0.0
    seen_ckpt = None
    vm_started = 0.0
    started_ok, resends = True, 0
    client: subprocess.Popen | None = None
    if live_endpoint() is not None:
        if args.adopt:  # keep the running job: just reattach and monitor it
            log("adopting the running VM")
            vm_started = time.time()
        else:  # a VM from an earlier orchestrator: its job state is unknown
            log("stopping leftover VM for a clean start")
            colab("stop", "-s", NAME)
    while time.time() < deadline:
        ep = live_endpoint()
        if ep is None:
            if client is not None:
                client.kill()
                client = None
            bal, _ = balance_and_rate()
            if start_balance - bal > args.budget:
                log(f"budget reached ({start_balance - bal:.2f} units); stopping")
                return
            gpu = new_vm(allowed)
            if gpu is None:
                log("no GPU available; retrying in 5 min")
                time.sleep(300)
                continue
            _, rate = balance_and_rate()
            log(f"new VM: {gpu}, burn rate {rate:.2f}/h")
            if rate > MAX_RATE[gpu]:
                log(f"{gpu} too expensive; stopping it")
                colab("stop", "-s", NAME)
                allowed.remove(gpu)
                continue
            ok = colab("upload", "-s", NAME, args.code, "/content/code.tgz").returncode == 0
            ok = ok and colab("upload", "-s", NAME, args.config, "/content/run.json").returncode == 0
            final, last = runs / "final.pt", runs / "last.pt"
            uploads = [(final, f"{remote}/final.pt")] if final.exists() else [(last, f"{remote}/last.pt")] if last.exists() else []
            uploads += [(ROOT / e["local"], e["remote"]) for e in cfg.get("extra_uploads", [])]
            for local, dest in uploads:
                if not ok:
                    break
                t = time.time()
                ok = upload_parts(local, dest)
                log(f"uploaded {local.relative_to(ROOT)} in {time.time() - t:.0f}s: {ok}")
            if not ok:
                log("upload failed; dropping this VM")
                colab("stop", "-s", NAME)
                continue
            client = attach_client("run_vm.py")
            vm_started = time.time()
            seen_ckpt = None
            started_ok = False
            resends = 0
            log("run_vm started")
            continue

        # On a fresh VM the first `colab exec` sometimes hangs while connecting and never sends
        # the cell. If the job has not written its first status line after 4 minutes and the
        # kernel is idle, send it again; after 3 tries, drop the VM.
        if not started_ok and time.time() - vm_started > 240:
            if read_status():
                started_ok = True
            elif "IDLE" in colab("status", "-s", NAME).stdout:
                if client is not None:
                    client.kill()
                resends += 1
                if resends > 3:
                    log("run_vm never started; dropping this VM")
                    colab("stop", "-s", NAME)
                    continue
                client = attach_client("run_vm.py")
                vm_started = time.time()
                log(f"run_vm did not start; sent it again ({resends})")
                continue

        if client is None or client.poll() is not None:
            client = attach_client("attach.py")
            log("client reattached")

        now = time.time()
        if now - last_ping > 60:
            last_ping = now
            try:
                state.client._issue_request(urljoin(state.client.colab_domain, f"{TUN_ENDPOINT}/{ep}/keep-alive/"),
                                            headers={"X-Colab-Tunnel": "Google"})
            except Exception as e:  # noqa: BLE001
                log(f"keep-alive failed: {str(e)[:200]}")
        if now - last_check > 180:
            last_check = now
            lines = read_status()
            if lines:
                log(f"vm: {lines[-1]}  (vm age {(now - vm_started) / 60:.0f} min)")
            ck = [line.split()[-1] for line in lines if " ckpt " in line]
            if ck and ck[-1] != seen_ckpt:
                t = time.time()
                if pull(f"{remote}/last.pt", runs / "last.pt"):
                    seen_ckpt = ck[-1]
                    if pull(f"{remote}/log.jsonl", runs / "log.vm.jsonl"):
                        merge_log(runs / "log.vm.jsonl", runs / "log.jsonl")
                    log(f"pulled checkpoint in {time.time() - t:.0f}s")
            if any("TRAIN DONE" in line for line in lines) and not (runs / "final.pt").exists():
                log(f"pulled final.pt: {pull(f'{remote}/final.pt', runs / 'final.pt')}")
                if pull(f"{remote}/log.jsonl", runs / "log.vm.jsonl"):
                    merge_log(runs / "log.vm.jsonl", runs / "log.jsonl")
            if any("ALL DONE" in line for line in lines):
                ok = pull(f"/content/results_{run}.tgz", runs / f"results_{run}.tgz")
                log(f"pulled results: {ok}")
                if ok:
                    break
            if any("FAILED" in line for line in lines[-3:]):
                log("VM reported a failure; pulling logs, results so far, and stopping for a human look")
                for name in ["status.txt", *cfg.get("logs", [])]:
                    pull(f"/content/{name}", runs / f"failed_{name}")
                break
        time.sleep(15)
    else:
        log("max hours reached; stopping")
    if client is not None:
        client.kill()
    colab("stop", "-s", NAME)
    bal, _ = balance_and_rate()
    log(f"stopped. spent {start_balance - bal:.2f} units this session")


if __name__ == "__main__":
    main()
