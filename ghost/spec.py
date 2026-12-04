"""Shared constants and label logic.

Source clips run at 32 fps (one frame every 2 demo ticks). The model sees
video at 16 fps: model step j is source frame 2j. All labels are stored at
32 fps and turned into 16 fps training targets by `build_steps`.
"""

from __future__ import annotations

import numpy as np

SRC_FPS = 32
STEP_FPS = 16
STEP = SRC_FPS // STEP_FPS  # source frames per model step

FULL_SIZE = (256, 144)  # whole screen, width x height
FOV_SIZE = 160  # crosshair crop: centre 320x320 of the 720p frame, halved
FOV_SRC = 320

# What the model sees, per architecture.
#   full: whole screen (width, height); fov_src: centre square taken from the 720p frame;
#   fov: its output size (fov_src/fov is 2 or 1).
VIEWS = {
    "v1": {"full": (256, 144), "fov_src": 320, "fov": 160},
    # v2: more detail, and a native-resolution crop around the crosshair for distant enemies.
    "v2": {"full": (320, 180), "fov_src": 224, "fov": 224},
}

# v2 keeps only what the HUD shows and nothing that encodes the player's own inputs
# (velocity, crouch amount, view pitch, airborne, ammo ticking down, being shot).
V2_STATE = [0, 1, 2, 4, 5, 6, 7, 14, 15, 16]  # indices into state_features()

MAPS = ["de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_overpass"]

# Bit order of the packed `buttons` field in the dataset's actions.npy.
PACKED_BUTTONS = ["forward", "back", "left", "right", "jump", "duck", "walk",
                  "fire", "rightclick", "reload", "inspect", "use"]
KEYS = ["forward", "back", "left", "right", "jump", "duck", "walk", "fire", "rightclick", "reload", "use"]
KEY_BITS = np.array([PACKED_BUTTONS.index(k) for k in KEYS])
FIRE_BIT = PACKED_BUTTONS.index("fire")

# Future horizons, in model steps (62.5 ms each).
HORIZONS = [1, 2, 4, 8]
FIRE_HORIZONS = [4, 8]

# Mouse movement bins (degrees). Symmetric, finer near zero.
_EDGES = np.array([0.05, 0.15, 0.3, 0.6, 1.0, 1.6, 2.5, 4.0, 6.0, 9.0, 13.0, 19.0, 28.0, 40.0, 60.0])
BIN_EDGES = np.concatenate([-_EDGES[::-1], _EDGES]).astype(np.float32)  # 30 edges -> 31 bins
_pos_centres = np.concatenate([(_EDGES[1:] + _EDGES[:-1]) / 2, [80.0]])
BIN_CENTRES = np.concatenate([-_pos_centres[::-1], [0.0], _pos_centres]).astype(np.float32)
N_BINS = len(BIN_CENTRES)
assert N_BINS == len(BIN_EDGES) + 1

WEAPON_VOCAB = 128
N_STATE = 18


def to_bins(delta: np.ndarray) -> np.ndarray:
    return np.searchsorted(BIN_EDGES, delta, side="right").astype(np.int64)


def wrap180(a: np.ndarray) -> np.ndarray:
    return (a + 180.0) % 360.0 - 180.0


def weapon_index(ids: np.ndarray) -> np.ndarray:
    """Map CS2 item ids (guns below 100, knives 500-526) into a small vocabulary; 0 = unknown."""
    ids = ids.astype(np.int64)
    out = np.zeros_like(ids)
    gun = (ids > 0) & (ids < 100)
    knife = (ids >= 500) & (ids < 527)
    out[gun] = ids[gun]
    out[knife] = 100 + ids[knife] - 500
    return out


def state_features(states: np.ndarray) -> np.ndarray:
    """Per-frame features a player can read off their own HUD and body."""
    yaw = np.deg2rad(states["yaw"].astype(np.float32))
    vx, vy = states["vel_x"].astype(np.float32), states["vel_y"].astype(np.float32)
    fwd = vx * np.cos(yaw) + vy * np.sin(yaw)
    side = -vx * np.sin(yaw) + vy * np.cos(yaw)
    ammo = states["ammo_clip"].astype(np.float32)
    f = np.stack([
        states["health"] / 100.0,
        states["armor_value"] / 100.0,
        states["has_helmet"],
        np.clip(ammo, 0, 60) / 30.0,
        states["is_scoped"],
        states["zoom_level"] / 2.0,
        states["is_reloading"],
        np.clip(states["flash_duration"], 0, 5) / 5.0,
        states["grounded"],
        states["duck_amount"],
        fwd / 250.0,
        side / 250.0,
        np.clip(states["vel_z"], -600, 600) / 300.0,
        states["pitch"] / 90.0,
        states["has_bomb"],
        states["has_defuser"],
        states["team_num"] == 3,
        states["took_fire_damage"],
    ], axis=1).astype(np.float32)
    assert f.shape[1] == N_STATE
    return np.nan_to_num(f, nan=0.0, posinf=0.0, neginf=0.0)


def labels_from_clip(actions: np.ndarray, states: np.ndarray, meta: dict) -> dict:
    """Compact 32 fps label arrays stored next to each processed clip."""
    assert len(actions) == len(states) == meta["frames"], "label/frame count mismatch"
    assert meta["fps"] == SRC_FPS
    return dict(
        yaw=states["yaw"].astype(np.float32),
        pitch=states["pitch"].astype(np.float32),
        buttons=actions["buttons"].astype(np.uint16),
        alive=states["player_alive"].astype(np.uint8),
        feats=state_features(states),
        weapon=weapon_index(states["active_weapon_id"]).astype(np.int16),
        map=np.int16(MAPS.index(meta["map"])),
        ticks=actions["tick"].astype(np.int64),
    )


def build_steps(lab: dict, n_video: int | None = None) -> dict:
    """Turn 32 fps labels into 16 fps model inputs and targets.

    Returns arrays indexed by model step j (source frame 2j):
      feats, weapon, prev_delta (yaw, pitch), prev_keys,
      delta_bins [H, n, 2], delta_deg [H, n, 2], delta_valid [H, n],
      keys [n, K], keys_valid [n], fire_within [F, n], fire_valid [F, n].
    """
    n32 = len(lab["yaw"])
    n = (n32 + STEP - 1) // STEP
    if n_video is not None:
        n = min(n, n_video)
    src = np.arange(n) * STEP
    yaw, pitch = lab["yaw"].astype(np.float64), lab["pitch"].astype(np.float64)
    alive = lab["alive"].astype(bool) & np.isfinite(yaw) & np.isfinite(pitch)
    buttons = lab["buttons"].astype(np.int64)

    # Alive for every source frame from a step up to a later step.
    dead_cum = np.concatenate([[0], np.cumsum(~alive)])

    def alive_span(a, b):  # inclusive source frame range, arrays
        return (dead_cum[b + 1] - dead_cum[a]) == 0

    out = {}
    out["feats"] = lab["feats"][src]
    out["weapon"] = lab["weapon"][src].astype(np.int64)
    out["alive"] = alive[src]

    # Previous action (what happened between step j-1 and j).
    prev = np.maximum(src - STEP, 0)
    pd_yaw = np.where(src > 0, wrap180(yaw[src] - yaw[prev]), 0.0)
    pd_pitch = np.where(src > 0, pitch[src] - pitch[prev], 0.0)
    out["prev_delta"] = np.nan_to_num(np.stack([pd_yaw, pd_pitch], -1)).astype(np.float32)
    prev_btn = np.zeros(n, dtype=np.int64)
    for off in range(STEP):
        idx = src - off
        ok = idx >= 0
        prev_btn[ok] |= buttons[idx[ok]]
    prev_btn = np.where(src > 0, prev_btn, 0)
    out["prev_keys"] = ((prev_btn[:, None] >> KEY_BITS) & 1).astype(np.float32)

    # Mouse targets over each horizon.
    H = len(HORIZONS)
    d_deg = np.zeros((H, n, 2), np.float32)
    d_valid = np.zeros((H, n), bool)
    for h, k in enumerate(HORIZONS):
        tgt = src + k * STEP
        ok = tgt < n32
        t = np.where(ok, tgt, 0)
        dy = wrap180(yaw[t] - yaw[src])
        dp = pitch[t] - pitch[src]
        d_deg[h, :, 0] = np.nan_to_num(dy)
        d_deg[h, :, 1] = np.nan_to_num(dp)
        d_valid[h] = ok & alive_span(src, np.minimum(t, n32 - 1)) & np.isfinite(dy) & np.isfinite(dp)
    out["delta_deg"] = d_deg
    out["delta_bins"] = to_bins(d_deg)
    out["delta_valid"] = d_valid

    # Keys held during the next step (source frames 2j+1, 2j+2).
    nxt = np.zeros(n, dtype=np.int64)
    k_ok = np.ones(n, bool)
    for off in range(1, STEP + 1):
        idx = src + off
        ok = idx < n32
        nxt[ok] |= buttons[idx[ok]]
        k_ok &= ok
    k_ok &= alive_span(src, np.minimum(src + STEP, n32 - 1))
    out["keys"] = ((nxt[:, None] >> KEY_BITS) & 1).astype(np.float32)
    out["keys_valid"] = k_ok

    # Will they shoot within the next k steps?
    fire = ((buttons >> FIRE_BIT) & 1).astype(np.int64)
    fire_cum = np.concatenate([[0], np.cumsum(fire)])
    F = len(FIRE_HORIZONS)
    fw = np.zeros((F, n), np.float32)
    fv = np.zeros((F, n), bool)
    for i, k in enumerate(FIRE_HORIZONS):
        end = src + k * STEP
        ok = end < n32
        e = np.minimum(end, n32 - 1)
        fw[i] = ((fire_cum[e + 1] - fire_cum[src + 1]) > 0).astype(np.float32)
        fv[i] = ok & alive_span(src, e)
    out["fire_within"] = fw
    out["fire_valid"] = fv

    # Onsets: not firing during the last 125 ms (4 source frames up to and including this
    # step), but firing within the horizon. This is the "will they start shooting" question,
    # separate from "are they still spraying".
    quiet = np.ones(n, bool)
    for off in range(4):
        idx = src - off
        ok = idx >= 0
        quiet[ok] &= fire[idx[ok]] == 0
    out["onset"] = fw * quiet[None]
    out["onset_valid"] = fv & quiet[None]

    # Steps worth oversampling in training: a shot onset in the next 250 ms, or a big
    # flick (>10 deg within 250 ms) starting from a calm crosshair (<1 deg last step).
    calm = np.abs(out["prev_delta"][:, 0]) < 1.0
    flick = (np.abs(d_deg[HORIZONS.index(4), :, 0]) > 10.0) & d_valid[HORIZONS.index(4)]
    out["event"] = (out["onset"][0] > 0) | (flick & calm)
    return out
