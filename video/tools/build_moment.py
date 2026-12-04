"""Build compositions/<id>.html for one highlight moment from templates/moment.html.

Usage: python video/tools/build_moment.py --project video/ghost-film --id m1 --moment assets/moments/m1 \
          --subtitle "de_mirage · match it never saw" [--freeze-at 6.2 --freeze-hold 1.5] [--volume 0.5]
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--id", required=True)
    ap.add_argument("--moment", required=True, help="asset path without extension, relative to the project")
    ap.add_argument("--subtitle", required=True)
    ap.add_argument("--freeze-at", type=float, default=None)
    ap.add_argument("--freeze-hold", type=float, default=1.5)
    ap.add_argument("--volume", type=float, default=0.5)
    ap.add_argument("--threshold", type=float, default=0.5)
    ap.add_argument("--reticle-horizon", type=int, default=2, help="index into horizons: 0=62ms 1=125ms 2=250ms 3=500ms")
    args = ap.parse_args()

    proj = Path(args.project)
    data_text = (proj / f"{args.moment}.json").read_text()
    data = json.loads(data_text)
    footage = data["duration"]
    mid = args.id
    src = f"{args.moment}.mp4"
    vol = f'data-volume="{args.volume}"'

    cfg = {"threshold": args.threshold, "reticleHorizon": args.reticle_horizon, "freeze": None}
    if args.freeze_at is None:
        dur = footage
        media = (f'<video id="{mid}-vid" class="clip {mid}-media" data-start="0" data-duration="{dur:.4f}" src="{src}" '
                 f'data-has-audio="true" {vol} playsinline></video>')
    else:
        at, hold = args.freeze_at, args.freeze_hold
        cfg["freeze"] = {"at": at, "hold": hold}
        dur = footage + hold
        still = f"{args.moment}-freeze.png"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(proj / src), "-vf",
                        f"select=eq(n\\,{int(round(at * data['src_fps']))})", "-frames:v", "1", str(proj / still)], check=True)
        media = (
            f'<video id="{mid}-vid" class="clip {mid}-media" data-start="0" data-duration="{at:.4f}" src="{src}" '
            f'data-has-audio="true" {vol} playsinline></video>\n'
            f'    <img id="{mid}-still" class="clip {mid}-media" data-start="{at:.4f}" data-duration="{hold:.4f}" src="{still}" alt="">\n'
            f'    <video id="{mid}-vid2" class="clip {mid}-media" data-start="{at + hold:.4f}" data-duration="{footage - at:.4f}" '
            f'data-media-start="{at:.4f}" src="{src}" data-has-audio="true" {vol} playsinline></video>'
        )

    html = (proj / "templates" / "moment.html").read_text()
    html = (html.replace("__MEDIA__", media).replace("__DATA__", data_text.replace("</", "<\\/"))
            .replace("__CFG__", json.dumps(cfg)).replace("__SUBTITLE__", args.subtitle)
            .replace("__DUR__", f"{dur:.4f}").replace("__ID__", mid))
    out = proj / "compositions" / f"{mid}.html"
    out.write_text(html)
    print(f"wrote {out} duration {dur:.3f}s")


if __name__ == "__main__":
    main()
