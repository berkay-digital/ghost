"""Print highlight candidates compactly; prefer called shots with a real flick predicted well."""

import json
import sys

h = json.load(open(sys.argv[1]))
c = [x for x in h["candidates"] if x["called"] and x["flick_deg"] >= 6 and x["aim_err_deg"] <= 0.35 * x["flick_deg"]]
c.sort(key=lambda x: -x["score"])
print(len(c), "candidates")
for x in c[:40]:
    print(f"{x['key']:30s} {x['map']:11s} w={x['weapon']:3d} kill={x['kill_t']:6.2f} onset={x['onset_t']:6.2f} "
          f"lead={x['lead_ms']:4d} flick={x['flick_deg']:5.1f} err={x['aim_err_deg']:4.1f} hs={x['headshot']} clip={x['clip_len']:.0f}")
