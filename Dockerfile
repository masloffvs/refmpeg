# syntax=docker/dockerfile:1
ARG BUN_VERSION=1.5.0

FROM oven/bun:${BUN_VERSION}-debian AS base
WORKDIR /app

# Only manifests, so that editing source code never reinstalls dependencies.
FROM base AS manifests
COPY package.json bun.lock ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/infra/package.json packages/infra/
COPY packages/node-sdk/package.json packages/node-sdk/
COPY packages/nodes/package.json packages/nodes/
COPY packages/protocol/package.json packages/protocol/

FROM manifests AS deps-server
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter @remppeg/api --filter @remppeg/worker

FROM manifests AS deps-all
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# ── Migrations and Drizzle Studio ────────────────────────────────────────────
FROM deps-all AS db-tools
COPY packages packages
WORKDIR /app/packages/infra
CMD ["bun", "src/migrate.ts"]

# ── API ──────────────────────────────────────────────────────────────────────
FROM deps-server AS api
COPY packages packages
COPY apps/api apps/api
RUN install -d -o bun -g bun -m 700 /keystore
USER bun
EXPOSE 4000
CMD ["bun", "apps/api/src/index.ts"]

# ── FFmpeg worker ────────────────────────────────────────────────────────────
FROM base AS ffmpeg
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ffmpeg fontconfig fonts-inter fonts-roboto-unhinted fonts-dejavu-core espeak-ng \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f

FROM ffmpeg AS worker
COPY --from=deps-server /app /app
COPY packages packages
COPY apps/worker apps/worker
RUN install -d -o bun -g bun -m 700 /keystore
USER bun
CMD ["bun", "apps/worker/src/index.ts"]

# ── Web ──────────────────────────────────────────────────────────────────────
FROM deps-all AS web-build
COPY packages packages
COPY apps/web apps/web
ARG APP_REVISION
RUN bun run --filter @remppeg/web build

FROM oven/bun:${BUN_VERSION}-alpine AS web
WORKDIR /app
COPY --from=web-build /app/apps/web/dist dist
COPY apps/web/server.ts .
USER bun
EXPOSE 3000
CMD ["bun", "server.ts"]
