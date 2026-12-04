"""Trace each floor plan into line art: wall outlines plus traffic contour lines (like a long exposure).

  python -m ghost.tactical.contours --maps app/public/maps

Reads <map>.png (alpha = walkable) and <map>.heat.png (visit density) from maps.py and writes
<map>.lines.json: {"width", "height", "walls": [svg path d], "flow": [{"level", "d"}]} in image pixels,
the same space as the PNGs and the map JSON bounds. Draw with Path2D or inline SVG.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from skimage.measure import approximate_polygon, find_contours

MAPS = ["de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_overpass"]
FLOW_LEVELS = (0.35, 0.5, 0.65, 0.8)


def path_d(c: np.ndarray, closed: bool) -> str:
    # find_contours gives (row, col); SVG wants x=col, y=row.
    pts = " L".join(f"{x:.1f} {y:.1f}" for y, x in c)
    return f"M{pts}{' Z' if closed else ''}"


def trace(img: np.ndarray, level: float, tol: float, min_len: float) -> list[str]:
    out = []
    for c in find_contours(img, level):
        if len(c) < 3:
            continue
        length = float(np.sum(np.hypot(*np.diff(c, axis=0).T)))
        if length < min_len:
            continue
        closed = bool(np.allclose(c[0], c[-1]))
        out.append(path_d(approximate_polygon(c, tolerance=tol), closed))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--maps", default="app/public/maps")
    args = ap.parse_args()
    d = Path(args.maps)
    for m in MAPS:
        alpha = np.asarray(Image.open(d / f"{m}.png").convert("RGBA"))[..., 3].astype(np.float32) / 255
        heat = np.asarray(Image.open(d / f"{m}.heat.png").convert("L")).astype(np.float32) / 255
        floor = gaussian_filter(alpha, 2.4)
        walls = trace(floor, 0.5, tol=1.1, min_len=60)
        # Traffic: smoothed density inside the floor, normalised so levels mean the same on every map.
        h = gaussian_filter(heat, 3.0) * (floor > 0.5)
        h = h / max(float(np.percentile(h[h > 0], 99.5)), 1e-6) if (h > 0).any() else h
        flow = [{"level": lv, "d": p} for lv in FLOW_LEVELS for p in trace(np.clip(h, 0, 1), lv, tol=1.0, min_len=40)]
        out = {"width": int(alpha.shape[1]), "height": int(alpha.shape[0]), "walls": walls, "flow": flow}
        (d / f"{m}.lines.json").write_text(json.dumps(out, separators=(",", ":")))
        size = (d / f"{m}.lines.json").stat().st_size / 1e3
        print(f"{m}: {len(walls)} wall paths, {len(flow)} flow paths, {size:.0f} kB")


if __name__ == "__main__":
    main()
