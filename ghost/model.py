"""GHOST: watches a player's screen and predicts their next inputs.

Each 16 fps step becomes one token built from
  - the whole screen (256x144) and a crosshair crop (160x160), each through a
    CNN whose spatial feature map is kept (where things are on screen matters),
  - HUD-level state (health, ammo, weapon, speed ...),
  - the player's previous input (sometimes hidden during training so the
    model has to rely on what it sees).
A causal transformer over the last 2 seconds of tokens predicts, at every step:
  - mouse movement over the next 62.5 / 125 / 250 / 500 ms (binned yaw and pitch),
  - which keys are held in the next step,
  - whether the player fires within the next 250 / 500 ms.
"""

from __future__ import annotations

import math

import numpy as np
import timm
import torch
import torch.nn as nn
import torch.nn.functional as F

from ghost import spec

MEAN = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1) * 255
STD = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1) * 255


class SpatialEncoder(nn.Module):
    def __init__(self, backbone: str, hw: tuple[int, int], d: int, pretrained: bool):
        super().__init__()
        self.net = timm.create_model(backbone, pretrained=pretrained, features_only=True, out_indices=(-1,))
        ch = self.net.feature_info.channels()[-1]
        with torch.no_grad():
            fh, fw = self.net(torch.zeros(1, 3, *hw))[-1].shape[-2:]
        self.reduce = nn.Sequential(nn.Conv2d(ch, 64, 1), nn.GELU())
        self.proj = nn.Linear(64 * fh * fw, d)
        self.norm = nn.LayerNorm(d)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # x: [N, 3, H, W] float, normalised
        f = self.reduce(self.net(x)[-1])
        return self.norm(self.proj(f.flatten(1)))


def signed_log(x: torch.Tensor) -> torch.Tensor:
    return torch.sign(x) * torch.log1p(x.abs())


class Ghost(nn.Module):
    def __init__(self, d: int = 384, layers: int = 4, heads: int = 6, ctx: int = 32,
                 backbone: str = "resnet18", pretrained: bool = True):
        super().__init__()
        self.ctx = ctx
        self.full = SpatialEncoder(backbone, (spec.FULL_SIZE[1], spec.FULL_SIZE[0]), d, pretrained)
        self.fov = SpatialEncoder(backbone, (spec.FOV_SIZE, spec.FOV_SIZE), d, pretrained)
        self.state = nn.Sequential(nn.Linear(spec.N_STATE, d), nn.GELU(), nn.Linear(d, d))
        self.weapon = nn.Embedding(spec.WEAPON_VOCAB, d)
        self.map = nn.Embedding(len(spec.MAPS), d)
        self.prev = nn.Sequential(nn.Linear(2 + len(spec.KEYS), d), nn.GELU(), nn.Linear(d, d))
        self.pos = nn.Parameter(torch.zeros(ctx, d))
        nn.init.normal_(self.pos, std=0.02)
        layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout=0.1, activation="gelu",
                                           batch_first=True, norm_first=True)
        self.temporal = nn.TransformerEncoder(layer, layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d)
        H = len(spec.HORIZONS)
        self.mouse_head = nn.Linear(d, H * 2 * spec.N_BINS)
        self.keys_head = nn.Linear(d, len(spec.KEYS))
        self.fire_head = nn.Linear(d, len(spec.FIRE_HORIZONS))
        self.register_buffer("mean", MEAN, persistent=False)
        self.register_buffer("std", STD, persistent=False)
        self.register_buffer("centres", torch.from_numpy(spec.BIN_CENTRES), persistent=False)

    def _images(self, x: torch.Tensor, enc: SpatialEncoder) -> torch.Tensor:
        B, T = x.shape[:2]
        x = x.flatten(0, 1).permute(0, 3, 1, 2).float()
        x = ((x - self.mean) / self.std).contiguous(memory_format=torch.channels_last)
        return enc(x).view(B, T, -1)

    def forward(self, batch: dict, prev_keep: torch.Tensor | None = None) -> dict:
        full, fov = batch["full"], batch["fov"]
        B, T = full.shape[:2]
        tok = self._images(full, self.full) + self._images(fov, self.fov)
        tok = tok + self.state(batch["feats"]) + self.weapon(batch["weapon"]) + self.map(batch["map"])[:, None]
        prev = torch.cat([signed_log(batch["prev_delta"]), batch["prev_keys"]], -1)
        p = self.prev(prev)
        if prev_keep is not None:
            p = p * prev_keep[..., None]
        tok = tok + p + self.pos[:T]
        mask = torch.triu(torch.full((T, T), float("-inf"), device=tok.device), 1)
        h = self.out_norm(self.temporal(tok, mask=mask, is_causal=True))
        H = len(spec.HORIZONS)
        return {
            "mouse": self.mouse_head(h).view(B, T, H, 2, spec.N_BINS),
            "keys": self.keys_head(h),
            "fire": self.fire_head(h),
        }

    def expected_delta(self, mouse_logits: torch.Tensor) -> torch.Tensor:
        """Expected yaw/pitch change in degrees from binned logits [..., N_BINS]."""
        return (mouse_logits.float().softmax(-1) * self.centres).sum(-1)


def losses(out: dict, batch: dict) -> dict:
    # mouse: out [B,T,H,2,N]; targets delta_bins [B,H,T,2], valid [B,H,T]
    tgt = batch["delta_bins"].permute(0, 2, 1, 3)  # [B,T,H,2]
    valid = batch["delta_valid"].permute(0, 2, 1).float()  # [B,T,H]
    ce = F.cross_entropy(out["mouse"].float().flatten(0, -2), tgt.flatten(), reduction="none", label_smoothing=0.02)
    ce = ce.view(tgt.shape).mean(-1)
    mouse = (ce * valid).sum() / valid.sum().clamp(min=1)

    kv = batch["keys_valid"].float()[..., None]
    kb = F.binary_cross_entropy_with_logits(out["keys"].float(), batch["keys"], reduction="none")
    keys = (kb * kv).sum() / (kv.sum() * len(spec.KEYS)).clamp(min=1)

    fv = batch["fire_valid"].permute(0, 2, 1).float()
    fb = F.binary_cross_entropy_with_logits(out["fire"].float(), batch["fire_within"].permute(0, 2, 1), reduction="none")
    fire = (fb * fv).sum() / fv.sum().clamp(min=1)
    return {"mouse": mouse, "keys": keys, "fire": fire, "total": mouse + 2.0 * keys + 2.0 * fire}


class SpatialEncoderV2(nn.Module):
    """CNN over [frame, previous frame] (6 channels), stride-16 feature map kept spatially."""

    def __init__(self, backbone: str, hw: tuple[int, int], d: int, pretrained: bool):
        super().__init__()
        self.net = timm.create_model(backbone, pretrained=pretrained, features_only=True, out_indices=(3,), in_chans=6)
        ch = self.net.feature_info.channels()[-1]
        with torch.no_grad():
            fh, fw = self.net(torch.zeros(1, 6, *hw))[-1].shape[-2:]
        self.grid = (fh, fw)
        self.reduce = nn.Sequential(nn.Conv2d(ch, 48, 1), nn.BatchNorm2d(48), nn.GELU())
        self.proj = nn.Linear(48 * fh * fw, d)
        self.norm = nn.LayerNorm(d)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.norm(self.proj(self.reduce(self.net(x)[-1]).flatten(1)))


class GhostV2(nn.Module):
    """Vision-first GHOST.

    No previous inputs and no movement telemetry: the only non-pixel inputs are what
    the HUD shows (health, armour, weapon, scope, reload, flash, bomb/kit, side) and the map.
    Each frame is paired with the one before, so camera and enemy motion come from pixels.
    """

    arch = "v2"

    def __init__(self, d: int = 384, layers: int = 4, heads: int = 6, ctx: int = 32,
                 backbone: str = "resnet18", pretrained: bool = True):
        super().__init__()
        self.ctx = ctx
        v = spec.VIEWS["v2"]
        self.full = SpatialEncoderV2(backbone, (v["full"][1], v["full"][0]), d, pretrained)
        self.fov = SpatialEncoderV2(backbone, (v["fov"], v["fov"]), d, pretrained)
        self.register_buffer("state_idx", torch.tensor(spec.V2_STATE), persistent=False)
        self.state = nn.Sequential(nn.Linear(len(spec.V2_STATE), d), nn.GELU(), nn.Linear(d, d))
        self.weapon = nn.Embedding(spec.WEAPON_VOCAB, d)
        self.map = nn.Embedding(len(spec.MAPS), d)
        self.fuse = nn.Sequential(nn.Linear(3 * d, 2 * d), nn.GELU(), nn.Linear(2 * d, d), nn.LayerNorm(d))
        self.pos = nn.Parameter(torch.zeros(ctx, d))
        nn.init.normal_(self.pos, std=0.02)
        layer = nn.TransformerEncoderLayer(d, heads, 4 * d, dropout=0.1, activation="gelu",
                                           batch_first=True, norm_first=True)
        self.temporal = nn.TransformerEncoder(layer, layers, enable_nested_tensor=False)
        self.out_norm = nn.LayerNorm(d)
        H, Fh = len(spec.HORIZONS), len(spec.FIRE_HORIZONS)
        self.mouse_head = nn.Linear(d, H * 2 * spec.N_BINS)
        self.keys_head = nn.Linear(d, len(spec.KEYS))
        self.fire_head = nn.Linear(d, Fh)
        self.onset_head = nn.Linear(d, Fh)
        self.register_buffer("mean", MEAN.repeat(1, 2, 1, 1), persistent=False)
        self.register_buffer("std", STD.repeat(1, 2, 1, 1), persistent=False)
        self.register_buffer("centres", torch.from_numpy(spec.BIN_CENTRES), persistent=False)

    def _images(self, x: torch.Tensor, enc: SpatialEncoderV2) -> torch.Tensor:
        B, T = x.shape[:2]
        prev = torch.cat([x[:, :1], x[:, :-1]], 1)  # the frame before (the first repeats itself)
        x = torch.cat([x, prev], -1).flatten(0, 1).permute(0, 3, 1, 2).float()
        x = ((x - self.mean) / self.std).contiguous(memory_format=torch.channels_last)
        return enc(x).view(B, T, -1)

    def forward(self, batch: dict, prev_keep: torch.Tensor | None = None) -> dict:  # prev_keep unused
        B, T = batch["full"].shape[:2]
        hud = self.state(batch["feats"].index_select(-1, self.state_idx))
        hud = hud + self.weapon(batch["weapon"]) + self.map(batch["map"])[:, None]
        tok = self.fuse(torch.cat([self._images(batch["full"], self.full), self._images(batch["fov"], self.fov), hud], -1))
        tok = tok + self.pos[:T]
        mask = torch.triu(torch.full((T, T), float("-inf"), device=tok.device), 1)
        h = self.out_norm(self.temporal(tok, mask=mask, is_causal=True))
        H = len(spec.HORIZONS)
        return {
            "mouse": self.mouse_head(h).view(B, T, H, 2, spec.N_BINS),
            "keys": self.keys_head(h),
            "fire": self.fire_head(h),
            "onset": self.onset_head(h),
        }

    def expected_delta(self, mouse_logits: torch.Tensor) -> torch.Tensor:
        return (mouse_logits.float().softmax(-1) * self.centres).sum(-1)


def bin_weights(sample_steps: list[dict]) -> torch.Tensor:
    """Per-(horizon, axis, bin) loss weights ~ freq^-0.5, so rare large moves are not drowned
    out by "the mouse stays still" (the collapse toward 0 deg seen in v1)."""
    H = len(spec.HORIZONS)
    counts = np.ones((H, 2, spec.N_BINS))
    for st in sample_steps:
        for h in range(H):
            ok = st["delta_valid"][h]
            for a in range(2):
                counts[h, a] += np.bincount(st["delta_bins"][h, ok, a], minlength=spec.N_BINS)
    freq = counts / counts.sum(-1, keepdims=True)
    w = freq ** -0.5
    w = w / (freq * w).sum(-1, keepdims=True)  # expected weight under the data = 1
    return torch.from_numpy(np.minimum(w, 20.0)).float()


def losses_v2(out: dict, batch: dict, bin_w: torch.Tensor, onset_pos_weight: float = 4.0) -> dict:
    tgt = batch["delta_bins"].permute(0, 2, 1, 3)  # [B,T,H,2]
    valid = batch["delta_valid"].permute(0, 2, 1).float()  # [B,T,H]
    ce = F.cross_entropy(out["mouse"].float().flatten(0, -2), tgt.flatten(), reduction="none", label_smoothing=0.02)
    H = len(spec.HORIZONS)
    hh = torch.arange(H, device=tgt.device).view(1, 1, H, 1).expand_as(tgt)
    aa = torch.arange(2, device=tgt.device).view(1, 1, 1, 2).expand_as(tgt)
    w = bin_w.to(tgt.device)[hh, aa, tgt]  # weight of each target's bin
    ce = (ce.view(tgt.shape) * w).mean(-1)
    mouse = (ce * valid).sum() / valid.sum().clamp(min=1)

    kv = batch["keys_valid"].float()[..., None]
    kb = F.binary_cross_entropy_with_logits(out["keys"].float(), batch["keys"], reduction="none")
    keys = (kb * kv).sum() / (kv.sum() * len(spec.KEYS)).clamp(min=1)

    fv = batch["fire_valid"].permute(0, 2, 1).float()
    fb = F.binary_cross_entropy_with_logits(out["fire"].float(), batch["fire_within"].permute(0, 2, 1), reduction="none")
    fire = (fb * fv).sum() / fv.sum().clamp(min=1)

    ov = batch["onset_valid"].permute(0, 2, 1).float()
    pw = torch.tensor(onset_pos_weight, device=ov.device)
    ob = F.binary_cross_entropy_with_logits(out["onset"].float(), batch["onset"].permute(0, 2, 1), reduction="none",
                                            pos_weight=pw)
    onset = (ob * ov).sum() / ov.sum().clamp(min=1)
    return {"mouse": mouse, "keys": keys, "fire": fire, "onset": onset,
            "total": mouse + 0.5 * keys + 2.0 * fire + 3.0 * onset}


def build_model(arch: str, **kw) -> nn.Module:
    return GhostV2(**kw) if arch == "v2" else Ghost(**kw)


@torch.no_grad()
def predict_clip(model: Ghost, st: dict, full: np.ndarray, fov: np.ndarray, map_idx: int,
                 device: str = "cuda", batch_windows: int = 16, hide_prev: bool = False) -> dict:
    """Run the model over a whole clip, causally, one prediction per step.

    Windows of length ctx overlap by half; each step's prediction comes from a
    window where it has at least ctx/2 steps of history (except at clip start).
    """
    from ghost.data import slice_steps

    model.eval()
    ctx = model.ctx
    hop = ctx // 2
    n = min(len(st["feats"]), len(full), len(fov))
    starts = list(range(0, max(1, n - hop), hop)) or [0]
    H = len(spec.HORIZONS)
    mouse_p = np.zeros((n, H, 2, spec.N_BINS), np.float32)
    keys_p = np.zeros((n, len(spec.KEYS)), np.float32)
    fire_p = np.zeros((n, len(spec.FIRE_HORIZONS)), np.float32)
    onset_p = np.zeros((n, len(spec.FIRE_HORIZONS)), np.float32)

    def pad_frames(x, s):
        w = x[s:s + ctx]
        if len(w) < ctx:
            w = np.concatenate([w, np.repeat(w[-1:], ctx - len(w), 0)])
        return w

    for i in range(0, len(starts), batch_windows):
        group = starts[i:i + batch_windows]
        items = [slice_steps(st, s, ctx) for s in group]
        batch = {k: torch.from_numpy(np.stack([it[k] for it in items])).to(device) for k in items[0]}
        batch["full"] = torch.from_numpy(np.stack([pad_frames(full, s) for s in group])).to(device)
        batch["fov"] = torch.from_numpy(np.stack([pad_frames(fov, s) for s in group])).to(device)
        batch["map"] = torch.full((len(group),), map_idx, dtype=torch.long, device=device)
        with torch.autocast(device_type="cuda" if device.startswith("cuda") else "cpu", dtype=torch.bfloat16,
                            enabled=device.startswith("cuda")):
            keep = torch.zeros(batch["feats"].shape[:2], device=device) if hide_prev else None
            out = model(batch, prev_keep=keep)
        m = out["mouse"].float().softmax(-1).cpu().numpy()
        k = out["keys"].float().sigmoid().cpu().numpy()
        f = out["fire"].float().sigmoid().cpu().numpy()
        o = out["onset"].float().sigmoid().cpu().numpy() if "onset" in out else None
        for b, s in enumerate(group):
            lo = 0 if s == 0 else hop
            hi = min(ctx, n - s)
            if lo >= hi:
                continue
            mouse_p[s + lo:s + hi] = m[b, lo:hi]
            keys_p[s + lo:s + hi] = k[b, lo:hi]
            fire_p[s + lo:s + hi] = f[b, lo:hi]
            if o is not None:
                onset_p[s + lo:s + hi] = o[b, lo:hi]
    expected = (mouse_p * spec.BIN_CENTRES).sum(-1)  # [n, H, 2]
    res = {"mouse_p": mouse_p, "mouse_deg": expected, "keys_p": keys_p, "fire_p": fire_p}
    if "onset" in out:
        res["onset_p"] = onset_p
    return res


def count_params(m: nn.Module) -> str:
    n = sum(p.numel() for p in m.parameters())
    return f"{n / 1e6:.1f}M"


def lr_at(step: int, total: int, warmup: int, peak: float) -> float:
    if step < warmup:
        return peak * step / warmup
    t = (step - warmup) / max(1, total - warmup)
    return peak * (0.05 + 0.95 * 0.5 * (1 + math.cos(math.pi * min(1.0, t))))
