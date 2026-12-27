# GHOST

GHOST reads Counter-Strike 2 match demos and predicts what happens next: round win odds, bomb site calls, next death, next grenade and landing spot, and player ghost paths 1, 2 and 3 seconds ahead.

## Data and license

- Trained on CounterStrike-1K (`ArnieRamesh/CounterStrike-Dataset` on Hugging Face), licensed under CC BY-NC 4.0. Models and sample matches are non-commercial.
- Players are anonymous (Player 1 to 10); never try to identify players.
- Counter-Strike 2 and its maps belong to Valve. Floor plans are generated from player footsteps with no game files.

## Structure

- `ghost/tactical/`: CPU-only LightGBM pipeline and demo analyzer.
  - `fetch_labels.py` -> `maps.py` -> `contours.py` -> `dataset.py` -> `train.py` -> `predict.py` -> `samples.py`.
  - `replay.py` builds the shared analysis JSON schema. `analyze.py` parses uploaded `.dem` files with `demoparser2==0.42.1` so features match training. Any feature change requires rebuilding `dataset.py` output and retraining.
  - Map JSON files carry display coordinates (`x`/`y`) and real coordinates (`rx`/`ry`) used by models. Nuke's lower floor is shifted for display in `predict.display_coords` after inference.
  - Public sample matches must come from held-out test-split matches.
- `ghost/` & `colab/`: Separate vision experiment (ResNet-18 + causal transformer predicting mouse movement and firing from gameplay video) and Colab training orchestration.
- `app/`: TanStack Start (Vite, React, TypeScript) + shadcn/ui (Base UI) + Tailwind CSS v4 web app.
  - Data contract: `docs/data-contract.md`.
  - Uploads (`src/server/jobs.ts`) run `python -m ghost.tactical.analyze` with per-IP/global rate limits, bounded threads, memory caps, and SSE progress streaming.
  - Dev server: `pnpm --dir app dev`. Production build: `pnpm --dir app build`.
- `video/`: HyperFrames project and tooling for the vision experiment showcase video.
- `Dockerfile`: Multi-stage production container (Node 22 + Python 3.12). Mount `runs/tactical` read-only at `/srv/ghost/runs/tactical` and a volume at `/srv/ghost/data/jobs`.
  - During an update two containers share the jobs volume. `src/server/storage.ts` holds the rules for whose files are whose; `app/scripts/check-jobs.mjs` tests them against a build.
  - `/samples`, `/maps` and `/models` may be cached for an hour by a CDN. After an update that changes these files, purge them there: while the servers change over, the old one can still answer for the new address.
- `data/` and `runs/` are git-ignored.
