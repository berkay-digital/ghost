"""Fill templates/outro.html with real evaluation numbers.

Usage: python video/tools/build_outro.py --project video/ghost-film --metrics runs/v1/eval/metrics.json \
          --highlights runs/v1/highlights.json --hit 7.0 --end 12.0
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--metrics", required=True)
    ap.add_argument("--highlights", required=True)
    ap.add_argument("--hit", type=float, required=True, help="scene time of the final music hit")
    ap.add_argument("--end", type=float, required=True, help="scene duration")
    args = ap.parse_args()

    m = json.loads(Path(args.metrics).read_text())
    h = json.loads(Path(args.highlights).read_text())
    shots = h["all_shot_onsets"]
    fire = m["fire"]["500ms"]
    aim = m["mouse"]["250ms"]

    # Big flicks (>10 degrees of yaw within 250 ms), compared with "keep turning the same way".
    n1 = round(100 * aim["big_turn_dir_acc"])
    base, ours = aim["big_turn_l1_yaw_const_velocity"], aim["big_turn_l1_yaw"]
    n2 = round(100 * (1 - ours / base))
    n3 = round(100 * shots["called_frac"])

    values = {"n1": n1, "n2": n2, "n3": n3, "hit": args.hit, "end": args.end}
    q = "“{}”".format
    subs = {
        "__U1__": "%", "__U2__": "%", "__U3__": "%",
        "__S1_LABEL__": "of big flicks: direction called 0.25 s early",
        "__S1_SUB__": f"vs {round(100 * aim['big_turn_dir_acc_const_velocity'])}% for {q('keep turning the same way')}.",
        "__S2_LABEL__": "smaller aim error on those flicks",
        "__S2_SUB__": f"{ours:.0f}° mean yaw error vs {base:.0f}° for the same baseline.",
        "__S3_LABEL__": "of shots called before the trigger pull",
        "__S3_SUB__": f"Median {shots['median_lead_ms']:.0f} ms of warning. Fire AUROC {fire['auroc']:.2f} "
                      f"vs {fire['auroc_firing_now_baseline']:.2f} for {q('already shooting')}.",
        "__FOOT__": f"{m['clips']} rounds from 16 pro matches it never saw, across all 8 maps.",
    }
    html = (Path(args.project) / "templates" / "outro.html").read_text()
    for k, v in subs.items():
        html = html.replace(k, v)
    html = html.replace("__VALUES__", json.dumps(values))
    out = Path(args.project) / "compositions" / "outro.html"
    out.write_text(html)
    print("wrote", out, values)


if __name__ == "__main__":
    main()
