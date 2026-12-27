<div align="center">

# GHOST

**It sees the next three seconds.**

A Counter-Strike 2 match reader and tactical replay engine. Drop a `.dem` file and watch small CPU models call what happens next: where every player moves, who wins the round, where the bomb goes down, who dies next, and where the next grenade lands.

[![Live Demo](https://img.shields.io/badge/live-ghost.berkay.digital-0a2a33?style=flat-square&labelColor=04141a)](https://ghost.berkay.digital)
[![Python 3.12](https://img.shields.io/badge/python-3.12-0a2a33?style=flat-square&labelColor=04141a)](https://www.python.org/)
[![TanStack Start](https://img.shields.io/badge/web-TanStack%20Start-0a2a33?style=flat-square&labelColor=04141a)](https://tanstack.com/start)
[![Code License: MIT](https://img.shields.io/badge/code-MIT-0a2a33?style=flat-square&labelColor=04141a)](LICENSE)
[![Models: CC BY-NC 4.0](https://img.shields.io/badge/models-CC%20BY--NC%204.0-0a2a33?style=flat-square&labelColor=04141a)](https://creativecommons.org/licenses/by-nc/4.0/)

<br />

<img src="docs/assets/hero.png" alt="GHOST landing view showing a live Mirage replay with glowing line art and player ghost paths" width="900" />

</div>

---

## What GHOST does

GHOST reads Counter-Strike 2 match demos directly from game state, four times a second. It uses no game files and never watches video. Floor plans are traced from player footsteps across training matches, and every player stays anonymous (`Player 1` to `Player 10`).

Six gradient-boosted tree models (LightGBM) plus a nearest-neighbour throw lookup run on a single CPU and produce a complete tactical breakdown:

- **Ghost paths.** Translucent doubles ahead of every living player showing where the model expects them 1, 2, and 3 seconds from now.
- **Live win odds.** Round win probability updated from alive counts, health, armour, guns, utility, economy, bomb state, positions, and in-match form.
- **Bomb site calls.** Predicts A or B before the plant from attacker movement, defender setup, and utility on each site.
- **Next death and duel odds.** Per-player 5-second death risk, duel favourites when enemies close in, and red danger halos on the map.
- **Next grenade and landing spot.** Predicts smoke, flash, molotov, or HE throws within 3 seconds and looks up the median landing spot from the five closest throws in pro matches.
- **Scorecard, impact, and turning points.** Every confident call gets graded against what actually happened. Each kill, plant, and defuse shifts win odds into player impact, match rating, round MVPs, and a 12-clip turning point reel.

<p align="center">
  <img src="docs/assets/replay.png" alt="Live round replay on Mirage with ghost paths, A-site call, win probability curve, and duel odds" width="900" />
</p>

<p align="center">
  <img src="docs/assets/overview.png" alt="Match overview showing final score, scorecard accuracy, and round-by-round win odds flow" width="900" />
</p>

## Benchmarks

Trained on 233 pro matches, calibrated on 43 validation matches, and scored on **42 held-out pro matches** across 8 maps (`Ancient`, `Anubis`, `Cache`, `Dust II`, `Inferno`, `Mirage`, `Nuke`, `Overpass`) that the models never saw. Every model is compared against a simple baseline rule.

| Task | GHOST | Baseline | Baseline rule |
| --- | ---: | ---: | --- |
| Round winner called at 30 s | **72%** | 66% | Counting players alive |
| Win odds AUC (all snapshots) | **0.86** | 0.81 | Players alive, bomb, time |
| Win odds Brier score (lower is better) | **0.151** | 0.171 | Players alive, bomb, time |
| Bomb site, 15 to 30 s before plant | **82%** | 57% | Map's usual site |
| Next death top pick dies next | **55%** | 39% | Closest to an enemy |
| Next death / duel AUC | **0.88 / 0.86** | 0.81 / 0.79 | Closest to an enemy |
| Ghost path error, 3 s ahead (moving) | **3.5 m** | 8.0 m | Straight-line velocity guess |
| Grenade type AUC (smoke / flash / molly / HE) | **0.90 / 0.89 / 0.93 / 0.92** | 0.50 | Random guess |
| Grenade landing spot, median error | **2.8 m** | 8.8 m | Usual spot from that callout |

All sample matches bundled in the web app come from the 42-match test split.

## How it works

```text
.dem file
        │
        ▼
demoparser2 0.42.1  ──►  4 Hz match timeline (replay.py schema)
        │
        ▼
Feature extraction  ──►  Global & per-player snapshots (features.py)
        │
        ▼
LightGBM + KNN      ──►  Win odds, site, death, kill, nade, 1-3s ghosts (predict.py)
        │
        ▼
Insights & scoring  ──►  Calls graded, economy, clutches, impact, MVP (insights.py)
        │
        ▼
JSON analysis       ──►  Canvas 2D replay + WebGL haze + SSE progress (app/)
```

### Repository layout

```text
ghost/
  tactical/         CPU tactical pipeline: demo parser, features, training, inference, insights
  *.py              Separate vision experiment (ResNet-18 + causal transformer on gameplay video)
app/                TanStack Start (Vite, React, TypeScript, Tailwind v4) web app and upload API
colab/              Colab GPU orchestration scripts for the vision experiment
video/              HyperFrames motion-graphics project for the vision experiment showcase
docs/               Data contract and README screenshots
Dockerfile          Multi-stage production image (Node 22 + Python 3.12)
```

## Quick start

### 1. Clone and install dependencies

Requires Python 3.12 (`uv`) and Node 22 (`pnpm`).

```bash
git clone https://github.com/berkay-digital/ghost.git
cd ghost
uv sync
pnpm --dir app install
```

### 2. Download the trained model bundle

Download the LightGBM models and KNN throw index (~86 MB compressed, ~214 MB unpacked) from [GitHub Releases](https://github.com/berkay-digital/ghost/releases):

```bash
mkdir -p runs/tactical
curl -L https://github.com/berkay-digital/ghost/releases/download/v1.0.0/ghost-tactical-models-v1.tar.gz \
  | tar -xz -C runs/tactical
```

### 3. Analyze a demo from the CLI

```bash
uv run python -m ghost.tactical.analyze \
  --demo path/to/match.dem \
  --out analysis.json \
  --models runs/tactical \
  --maps app/public/maps
```

The output is a single JSON file matching [docs/data-contract.md](docs/data-contract.md).

### 4. Run the web app locally

```bash
GHOST_MAPS="$(pwd)/app/public/maps" pnpm --dir app dev
```

Open `http://localhost:3000`. The 8 held-out pro matches work immediately without downloading models; uploading your own `.dem` files requires the model bundle in `runs/tactical`.

### 5. Run with Docker

```bash
docker build -t ghost .
docker run --rm -p 3000:3000 \
  -v "$(pwd)/runs/tactical:/srv/ghost/runs/tactical:ro" \
  -v ghost-jobs:/srv/ghost/data/jobs \
  ghost
```

The `ghost-jobs` volume keeps uploaded matches for their 12 hours when the container is replaced.

## Vision experiment

Before the tactical demo reader, this repo started as a vision model (`ghost/model.py`, 31.6M parameters: dual ResNet-18 encoders + causal transformer) trained on first-person 720p gameplay video to predict mouse movement, keys, and firing 62 to 500 ms ahead.

Scored on 800 held-out rounds, the model learned to anticipate shots (0.92 AUROC at 0.5 s; 37% of shots called 125 ms early in v2, dropping to 0% when the screen is blacked out), but did not beat a simple "crosshair stays still" rule on future aim error (8.1 deg vs 7.7 deg at 250 ms). The full ablation table is documented on the site's `/how-it-works` page. None of the vision code runs in the web app.

## Data, privacy, and license

- **Dataset.** Trained on [CounterStrike-1K](https://huggingface.co/datasets/ArnieRamesh/CounterStrike-Dataset) by Anirudhh Ramesh ([project page](https://arnieramesh.com/counterstrike/)), licensed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). Trained model weights and sample match analyses are non-commercial only.
- **Privacy.** Player names and Steam IDs are stripped during parsing and never leave the analyzer. Uploaded demos are deleted as soon as parsing finishes, and analyses are removed after 12 hours.
- **Code license.** Source code is released under the [MIT License](LICENSE). Counter-Strike 2 and its maps belong to Valve Corporation. GHOST is not affiliated with Valve and ships no game files.
