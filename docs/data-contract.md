# Data the web app reads

All static, served from `app/public/`. Types live in `app/src/lib/analysis.ts`.

## `/samples/index.json` (`SampleInfo[]`)
One entry per sample match (held-out test matches, one per map). `id` is the file name: `/samples/<id>.json`.

## `/samples/<id>.json` (`Analysis`)
The match: rounds with 4 Hz player series and events, plus model output:
- `round.pred`: per-frame `win_ct`, `site {A,B}`, `death` and `kill` per player (next 5 s), `nade` per player (grenade call with landing spot or null), `ghost` per player (`[dx1,dy1,dx2,dy2,dx3,dy3]`, offset 1/2/3 s ahead).
- `round.calls`: the model's calls with `hit` true/false (see `Call` docs). `analysis.scorecard` totals them.
- `round.economy` (buy type per side), `round.pre_win_ct` (odds at freeze end), `round.impact` (win % points per player), `round.mvp`, `round.clutch`.
- `analysis.stats` (ratings, opening kills/deaths, 3k+ rounds, clutches), `analysis.turning` (12 biggest swings), `analysis.mvp`, `analysis.final`.
`/hero.json` is a single-round Analysis for the landing page.

## Uploaded demos
Same `Analysis` from `GET /api/jobs/<id>/analysis` (expires after 12 h). Upload in parts: `POST /api/uploads {size}` -> `{upload, chunk}`, then `PUT /api/uploads/<upload>?offset=<n>` per part in order, then `POST /api/uploads/<upload>/finish` -> `{job}`; progress: SSE `GET /api/jobs/<id>/events` (`queued`, `header {map}`, `parsed {rounds, facts[]}`, `models`, `done`, `error {message}`).

## `/models/report.json` (model report for How it works and Model pages)
```
{
  "data": { "matches": 318, "train": 233, "val": 43, "test": 42, "rounds": int, "maps": [str], "snapshots": int, "player_rows": int },
  "models": [
    { "key": "win", "name": str, "question": str, "inputs": [str], "algorithm": str,
      "metrics": [{ "label": str, "model": str, "baseline": str, "baseline_label": str }],
      "calibration": [{ "pred": float, "actual": float, "n": int }] | null,
      "importance": [{ "feature": str, "gain": float }] | null,
      "by_time": [{ "label": str, "model": float, "baseline": float }] | null }
  ],
  "vision": { "summary": str, "rows": [{ "label": str, "v1": str, "v1_hidden": str, "v2": str, "v2_black": str }] },
  "files": [{ "name": str, "size_mb": float, "description": str }]
}
```
`/models/card.json` stays as the short headline list (label, model, baseline, baseline_label).

## Links
Site-wide links live in one place in the app (`src/lib/site.ts`): GitHub `https://github.com/berkay-digital/ghost`, dataset `https://huggingface.co/datasets/ArnieRamesh/CounterStrike-Dataset`, dataset page `https://arnieramesh.com/counterstrike/`.
