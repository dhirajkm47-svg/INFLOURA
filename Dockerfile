# syntax=docker/dockerfile:1.7
# INFLOURA Option A Production Image:
# Single-node Node.js runtime + bundled FFmpeg/FFprobe + persistent POSIX volume support + Cloudflare R2 optional media.
# Safety Invariant: Execution and optional AI/Video workers remain DISABLED by default.

FROM node:22.14.0-bookworm-slim AS builder

WORKDIR /app

# Native toolchain required only during build for better-sqlite3 compilation
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Activate pinned package manager matching root package.json ("pnpm@11.16.0")
RUN corepack enable && corepack prepare pnpm@11.16.0 --activate

# Copy lockfile & workspace manifests first for deterministic dependency caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/schemas/package.json ./packages/schemas/
COPY packages/database/package.json ./packages/database/
COPY packages/tools/package.json ./packages/tools/
COPY packages/agent-runtime/package.json ./packages/agent-runtime/
COPY apps/api/package.json ./apps/api/
COPY apps/worker/package.json ./apps/worker/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --frozen-lockfile

# Copy workspace sources and build all packages + web UI cleanly
COPY packages ./packages
COPY apps ./apps

# Clear any host-side *.tsbuildinfo before building cleanly inside Linux container
RUN pnpm run clean && pnpm run build

# Strip devDependencies for minimal runtime surface while preserving workspace symlinks and native addons
RUN CI=true pnpm install --prod --frozen-lockfile --offline

# ---------------------------------------------------------------------------
# Runtime Stage
# ---------------------------------------------------------------------------
FROM node:22.14.0-bookworm-slim AS runner

WORKDIR /app

# Install runtime FFmpeg + FFprobe, tini for PID-1 zombie reaping & SIGTERM forwarding, and CA certs
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    tini \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Prepare persistent data, media scratch, and SQLite backup mount points owned by non-root `node` user
RUN mkdir -p /data/media /data/scratch /data/backups && chown -R node:node /app /data

# Copy pruned pnpm virtual store + workspace package node_modules symlinks + built dist outputs
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=node:node /app/packages/schemas/package.json ./packages/schemas/package.json
COPY --from=builder --chown=node:node /app/packages/schemas/dist ./packages/schemas/dist
COPY --from=builder --chown=node:node /app/packages/schemas/node_modules ./packages/schemas/node_modules
COPY --from=builder --chown=node:node /app/packages/database/package.json ./packages/database/package.json
COPY --from=builder --chown=node:node /app/packages/database/dist ./packages/database/dist
COPY --from=builder --chown=node:node /app/packages/database/node_modules ./packages/database/node_modules
COPY --from=builder --chown=node:node /app/packages/tools/package.json ./packages/tools/package.json
COPY --from=builder --chown=node:node /app/packages/tools/dist ./packages/tools/dist
COPY --from=builder --chown=node:node /app/packages/tools/node_modules ./packages/tools/node_modules
COPY --from=builder --chown=node:node /app/packages/agent-runtime/package.json ./packages/agent-runtime/package.json
COPY --from=builder --chown=node:node /app/packages/agent-runtime/dist ./packages/agent-runtime/dist
COPY --from=builder --chown=node:node /app/packages/agent-runtime/node_modules ./packages/agent-runtime/node_modules
COPY --from=builder --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=builder --chown=node:node /app/apps/worker/package.json ./apps/worker/package.json
COPY --from=builder --chown=node:node /app/apps/worker/dist ./apps/worker/dist
COPY --from=builder --chown=node:node /app/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=builder --chown=node:node /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist

# Safe-by-default operational environment (Option A single-node, all active side effects OFF)
ENV NODE_ENV=production \
    PORT=4000 \
    HOST=0.0.0.0 \
    INFLOURA_DB_PATH=/data/infloura.db \
    INFLOURA_MANAGED_MEDIA_DIR=/data/media \
    INFLOURA_R2_SCRATCH_DIR=/data/scratch \
    INFLOURA_DB_BACKUP_DIR=/data/backups \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe \
    INFLOURA_MEDIA_STORAGE_PROVIDER=local \
    INFLOURA_MEDIA_LIMITS_PROFILE=render_free \
    INSTAGRAM_EXECUTION_ENABLED=false \
    INSTAGRAM_EXECUTION_MODE=MOCK \
    INFLOURA_INSTAFLOW_PROVIDER=mock \
    VIDEO_EDITING_WORKER_ENABLED=false \
    AI_SCENE_PLANNING_WORKER_ENABLED=false \
    WORKER_MEDIA_MAINTENANCE_ENABLED=false \
    INFLOURA_BACKUP_SCHEDULER_ENABLED=false

VOLUME ["/data"]
EXPOSE 4000

USER node

STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '4000') + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/api/dist/index.js"]
