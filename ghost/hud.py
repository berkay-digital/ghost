"""Export one highlight moment for the video: a cut of the original footage plus HUD data.

Usage:
  python -m ghost.hud --clip data/proc/test/<key> --preds runs/v1/eval/preds/<key>.npz \
      --raw data/raw/<key> --events data/meta/events/<match>.parquet --start 41.0 --end 52.0 \
      --out video/ghost-film/assets/moments/m1
Writes <out>.mp4 (1280x720, 32 fps, with game audio) and <out>.json.
`--raw` is the path prefix of the dataset files (<raw>.rgb.mp4, <raw>.audio.flac, <raw>.metadata.json).
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
import pandas as pd

from ghost import spec
from ghost.highlights import nz

# Horizontal FOV by (weapon id, zoom level); everything else is 106.26 degrees at 16:9.
FOV_DEFAULT = 106.26019596567032
FOV_ZOOM = {
    (8, 1): 57.8224, (39, 1): 57.8224,
    (9, 1): 51.7740, (9, 2): 13.3071,
    (11, 1): 51.7740, (11, 2): 19.9122, (38, 1): 51.7740, (38, 2): 19.9122,
    (40, 1): 51.7740, (40, 2): 19.9122,
}


def load_states_raw(raw: Path) -> np.ndarray:
    return np.load(f"{raw}.states.npy", allow_pickle=False)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clip", required=True)
    ap.add_argument("--preds", required=True)
    ap.add_argument("--raw", required=True)
    ap.add_argument("--events", required=True)
    ap.add_argument("--start", type=float, required=True, help="seconds into the clip")
    ap.add_argument("--end", type=float, required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    clip = Path(args.clip)
    lab = dict(np.load(clip / "labels.npz"))
    meta = json.loads((clip / "meta.json").read_text())
    pr = dict(np.load(args.preds))
    states = load_states_raw(Path(args.raw))

    f0 = int(round(args.start * spec.SRC_FPS))
    f1 = int(round(args.end * spec.SRC_FPS))
    f1 = min(f1, len(lab["yaw"]))
    s0, s1 = f0 // spec.STEP, (f1 + spec.STEP - 1) // spec.STEP
    s1 = min(s1, len(pr["fire_p"]))

    buttons = lab["buttons"][f0:f1].astype(int)
    bit = {k: spec.PACKED_BUTTONS.index(k) for k in spec.KEYS}
    actual = {k: ((buttons >> b) & 1).tolist() for k, b in bit.items()}

    wid = states["active_weapon_id"][f0:f1].astype(int)
    zoom = states["zoom_level"][f0:f1].astype(int)
    fov = [FOV_ZOOM.get((w, z), FOV_DEFAULT) for w, z in zip(wid, zoom)]

    # Aim predictions: expected yaw/pitch change per horizon, degrees.
    aim = np.asarray(pr["mouse_deg"][s0:s1], np.float32)  # [n, H, 2]
    conf = np.asarray(pr["mouse_conf"][s0:s1], np.float32)
    # Ground truth at the same horizons, for the "predicted vs actual" overlay.
    yaw, pitch = lab["yaw"].astype(np.float64), lab["pitch"].astype(np.float64)
    true_aim = np.zeros_like(aim)
    for h, k in enumerate(spec.HORIZONS):
        src = np.arange(s0, s1) * spec.STEP
        tgt = np.minimum(src + k * spec.STEP, len(yaw) - 1)
        true_aim[:, h, 0] = spec.wrap180(yaw[tgt] - yaw[src])
        true_aim[:, h, 1] = pitch[tgt] - pitch[src]

    ev = pd.read_parquet(args.events)
    pid, rnd = meta["player_id"], meta["round_idx"]
    t0_tick = meta["frame0_tick"] + f0 * meta["frame_tick_stride"]
    t1_tick = meta["frame0_tick"] + f1 * meta["frame_tick_stride"]
    sel = ev[(ev.round_idx == rnd) & (ev.tick >= t0_tick) & (ev.tick < t1_tick)]
    events = []
    for r in sel.itertuples():
        t = (r.tick - t0_tick) / 64.0
        attacker, victim = nz(r.attacker_id, -1), nz(r.player_id, -1)
        if r.event == "player_death" and attacker == pid and victim != pid:
            events.append({"t": t, "kind": "kill", "headshot": bool(nz(r.headshot, False)), "weapon": int(nz(r.weapon_id))})
        elif r.event == "player_death" and victim == pid:
            events.append({"t": t, "kind": "death"})
        elif r.event == "player_hurt" and attacker == pid and victim != pid:
            events.append({"t": t, "kind": "hit", "dmg": int(nz(r.dmg_health))})

    data = {
        "key": meta["sample_key"], "map": meta["map"], "side": meta["team_side"],
        "duration": (f1 - f0) / spec.SRC_FPS,
        "src_fps": spec.SRC_FPS, "step_fps": spec.STEP_FPS,
        "step_offset": (s0 * spec.STEP - f0) / spec.SRC_FPS,  # time of first step relative to segment start
        "horizons_ms": [k * 1000 / spec.STEP_FPS for k in spec.HORIZONS],
        "keys": spec.KEYS,
        "pred": {
            "fire": np.round(pr["fire_p"][s0:s1].astype(np.float32), 3).tolist(),
            "keys": np.round(pr["keys_p"][s0:s1].astype(np.float32), 3).tolist(),
            "aim": np.round(aim, 2).tolist(),
            "aim_conf": np.round(conf, 3).tolist(),
            "aim_true": np.round(true_aim, 2).tolist(),
            **({"onset": np.round(pr["onset_p"][s0:s1].astype(np.float32), 3).tolist()} if "onset_p" in pr else {}),
        },
        "actual": actual,
        "health": states["health"][f0:f1].astype(int).tolist(),
        "weapon": wid.tolist(),
        "fov": np.round(fov, 3).tolist(),
        "events": events,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.with_suffix(".json").write_text(json.dumps(data, separators=(",", ":")))

    # Cut the original footage with its game audio, frame exact.
    subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-i", f"{args.raw}.rgb.mp4", "-i", f"{args.raw}.audio.flac",
        "-filter_complex",
        f"[0:v]trim=start_frame={f0}:end_frame={f1},setpts=PTS-STARTPTS[v];"
        f"[1:a]atrim=start={f0 / spec.SRC_FPS}:end={f1 / spec.SRC_FPS},asetpts=PTS-STARTPTS[a]",
        "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-crf", "14", "-preset", "slow", "-pix_fmt", "yuv420p",
        "-g", "16", "-c:a", "aac", "-b:a", "256k", str(out.with_suffix(".mp4")),
    ], check=True)
    print("wrote", out.with_suffix(".json"), out.with_suffix(".mp4"), f"{len(events)} events")


if __name__ == "__main__":
    main()
