# GHOST Web App

TanStack Start (Vite + React + TypeScript + Tailwind CSS v4) frontend and API server for GHOST.

See the root [README.md](../README.md) for architecture, setup, model downloads, and deployment instructions.

## Local development

```bash
pnpm install
pnpm dev
```

To test demo uploads locally, set `GHOST_PYTHON` (pointing to a Python 3.12 environment with `requirements-web.txt` installed) and place the model bundle in `../runs/tactical`.

## Production build

```bash
pnpm build
node .output/server/index.mjs
```
