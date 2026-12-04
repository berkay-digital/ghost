"""Draw each map's floor plan from where players actually stood, plus callout label positions.

No game assets: the plan is a density image of every recorded player position on the map.
Usage: python -m ghost.tactical.maps --labels data/tactical/labels --out app/public/maps
Writes <out>/<map>.png (RGBA: white floor, alpha = walkable) and <out>/<map>.json.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from PIL import Image, ImageFilter

PX = 1024  # longest side of the image in pixels
LEVELS = {"de_nuke": -495.0}  # maps with stacked floors: z below this is the lower floor
LEVEL_GAP = 350.0  # game units between the two floor panels


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--labels", default="data/tactical/labels")
    ap.add_argument("--out", default="app/public/maps")
    ap.add_argument("--per-map", type=int, default=0, help="matches per map (0: all downloaded)")
    ap.add_argument("--min-visits", type=int, default=3, help="pixel visits needed to count as floor")
    args = ap.parse_args()
    labels, out = Path(args.labels), Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    matches = pd.read_parquet(labels / "matches.parquet")
    for map_name, g in matches.groupby("map"):
        frames = []
        for mid in g.match_id[: args.per_map or None]:
            f = labels / mid / "states.parquet"
            if not f.exists():
                continue
            s = pd.read_parquet(f, columns=["tick", "pos_x", "pos_y", "pos_z", "last_place_name", "player_alive"])
            s = s[s.player_alive.fillna(False) & (s.tick % 16 == 0)]
            frames.append(s)
        if not frames:
            print(f"{map_name}: no data yet")
            continue
        s = pd.concat(frames)
        s["raw_x"], s["raw_y"] = s.pos_x, s.pos_y
        levels = None
        if map_name in LEVELS:
            # Two floors over each other: draw the lower one as its own panel below the upper one.
            split = LEVELS[map_name]
            low = s.pos_z.to_numpy(float) < split
            ux, uy = s.pos_x[~low], s.pos_y[~low]
            lx, ly = s.pos_x[low], s.pos_y[low]
            ox = float(np.percentile(ux, 0.05) - np.percentile(lx, 0.05))
            oy = float(np.percentile(uy, 0.05) - LEVEL_GAP - np.percentile(ly, 99.95))
            s.loc[low, "pos_x"] += ox
            s.loc[low, "pos_y"] += oy
            levels = {"split_z": split, "offset": [ox, oy],
                      "lower_top_y": float(np.percentile(ly, 99.95) + oy + LEVEL_GAP / 2)}
        x, y = s.pos_x.to_numpy(float), s.pos_y.to_numpy(float)
        lo_x, hi_x = np.percentile(x, [0.05, 99.95])
        lo_y, hi_y = np.percentile(y, [0.05, 99.95])
        pad = 150
        lo_x, hi_x, lo_y, hi_y = lo_x - pad, hi_x + pad, lo_y - pad, hi_y + pad
        scale = PX / max(hi_x - lo_x, hi_y - lo_y)  # pixels per game unit
        w, h = int((hi_x - lo_x) * scale) + 1, int((hi_y - lo_y) * scale) + 1
        # Image y grows downward; game y grows "north", so flip it.
        px = ((x - lo_x) * scale).astype(int).clip(0, w - 1)
        py = ((hi_y - y) * scale).astype(int).clip(0, h - 1)
        grid = np.zeros((h, w), np.float32)
        np.add.at(grid, (py, px), 1.0)
        # A few stray positions (spawn teleports, noclip at warmup) draw thin lines: need repeat visits.
        occ = (grid >= args.min_visits).astype(np.uint8) * 255
        # Close small gaps (players do not touch every pixel), drop specks (jumps, boosts), soften the edge.
        img = Image.fromarray(occ).filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
        img = img.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(3))
        img = img.filter(ImageFilter.GaussianBlur(1.2))
        dens = np.log1p(grid)
        dens = (dens / max(dens.max(), 1e-6) * 255).astype(np.uint8)
        dens_img = Image.fromarray(dens).filter(ImageFilter.GaussianBlur(3))
        rgba = np.zeros((h, w, 4), np.uint8)
        rgba[..., 0] = rgba[..., 1] = rgba[..., 2] = 255
        rgba[..., 3] = np.asarray(img)
        Image.fromarray(rgba).save(out / f"{map_name}.png", optimize=True)
        Image.fromarray(np.asarray(dens_img)).save(out / f"{map_name}.heat.png", optimize=True)
        # Callouts: the median spot of each named area.
        places = []
        for name, p in s.groupby("last_place_name"):
            if not name or len(p) < 0.0005 * len(s):
                continue
            # x/y: where to draw the label; rx/ry: real game position (used by the models).
            places.append({"name": str(name), "x": float(p.pos_x.median()), "y": float(p.pos_y.median()),
                           "z": float(p.pos_z.median()), "rx": float(p.raw_x.median()), "ry": float(p.raw_y.median()),
                           "n": int(len(p))})
        meta = {"map": map_name, "bounds": [lo_x, lo_y, hi_x, hi_y], "scale": scale, "width": w, "height": h,
                "z_range": [float(np.percentile(s.pos_z, 1)), float(np.percentile(s.pos_z, 99))], "places": places}
        if levels:
            meta["levels"] = levels
        (out / f"{map_name}.json").write_text(json.dumps(meta, indent=1))
        print(f"{map_name}: {len(s):,} positions from {len(frames)} matches, {w}x{h}px, {len(places)} callouts")


if __name__ == "__main__":
    main()
