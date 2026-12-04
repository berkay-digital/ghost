"""Quick look at one match's state and events: round timing, coverage, places."""

import sys
from pathlib import Path

import pandas as pd

d = Path(sys.argv[1])
s = pd.read_parquet(d / "states.parquet")
e = pd.read_parquet(d / "events.parquet")
print(s.dtypes.to_string())
print("rows", len(s), "players", s.player_id.nunique(), "rounds", s.round_idx.nunique())
r = s.groupby("round_idx").tick.agg(["min", "max", "count"])
ev = e[e.event.isin(["round_start", "round_freeze_end", "round_end", "bomb_planted", "round_officially_ended"])]
print(ev.pivot_table(index="round_idx", columns="event", values="tick", aggfunc="min").join(r).head(8).to_string())
print("places", s.last_place_name.value_counts().head(30).to_dict())
print("events", e.event.value_counts().to_dict())
one = s[(s.round_idx == s.round_idx.min()) & (s.tick == s.tick[s.round_idx == s.round_idx.min()].min() + 640)]
print(one[["player_id", "team_num", "pos_x", "pos_y", "health", "balance", "active_weapon_id", "inventory_ids", "has_bomb", "last_place_name"]].to_string())
