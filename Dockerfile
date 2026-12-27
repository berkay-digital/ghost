# GHOST web app: TanStack Start server (Node) + the Python demo analyzer.
# Build from the repo root:
#   docker build -t ghost .
# Mount the trained model bundle read-only at runtime:
#   docker run -p 3000:3000 -v /path/to/runs/tactical:/srv/ghost/runs/tactical:ro \
#     -v ghost-jobs:/srv/ghost/data/jobs ghost
# The jobs volume keeps uploaded matches when the container is replaced. It must be writable by
# user 10001 (a new named volume is).
# Both stages are Debian bookworm, so the Node binary copied across links against the same glibc.
FROM node:22-bookworm-slim AS web
WORKDIR /src/app
RUN corepack enable
COPY app/package.json app/pnpm-lock.yaml app/pnpm-workspace.yaml app/.npmrc ./
RUN pnpm install --frozen-lockfile
COPY app/ ./
# One file at a time: compressing the match files would otherwise take every core of the build host.
RUN UV_THREADPOOL_SIZE=1 pnpm build

FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=web /usr/local/bin/node /usr/local/bin/node
WORKDIR /srv/ghost
COPY requirements-web.txt ./
RUN pip install --no-cache-dir -r requirements-web.txt
COPY ghost/tactical/ ghost/tactical/
COPY app/public/maps/ data/tactical/maps/
COPY --from=web /src/app/.output app/.output
COPY vitals.mjs ./
# Readable but not writable for the app user (files on the build host may be 0600).
RUN mkdir -p runs/tactical && chmod -R a+rX,go-w ghost runs data app vitals.mjs
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    GHOST_ROOT=/srv/ghost \
    GHOST_PYTHON=/usr/local/bin/python \
    GHOST_JOBS=/srv/ghost/data/jobs \
    GHOST_MODELS=/srv/ghost/runs/tactical \
    GHOST_MAPS=/srv/ghost/data/tactical/maps \
    GHOST_ANALYZER_MEMORY_GB=2.5 \
    SERVER_SHUTDOWN_TIMEOUT=8 \
    MALLOC_ARENA_MAX=2 \
    PYTHONDONTWRITEBYTECODE=1
RUN useradd -r -u 10001 ghost && mkdir -p data/jobs && chown ghost data/jobs
USER ghost
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/models/card.json').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "./vitals.mjs", "app/.output/server/index.mjs"]
