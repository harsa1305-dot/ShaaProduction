# ==============================================================================
# STATUS: OPTIONAL & UNUSED REFERENCE ONLY (NOT DEPLOYED / NOT ACTIVE)
# Active SHAA Productions rendering uses LOCAL MANUAL FFmpeg WORKER via Windows
# terminal (`npm run worker:ffmpeg:poll`, $0.00/mo — zero paid Cloud Worker).
# Retained strictly as optional reference; zero runtime dependency from Next.js.
# ==============================================================================
# SHAA Productions — Optional Docker FFmpeg 9.1 Assembly Worker (linux/amd64)
# ==============================================================================
# Build context: repository root (uses `.dockerignore` to exclude `.env*`, `src/`,
# `tests/`, `node_modules/`, and private media assets).
#
# Compatible with:
#   - Railway Persistent Service (PRIMARY RECOMMENDED — see worker/railway.json)
#   - Vercel Daemons (Public Beta — Pro plan; see worker/vercel-daemon.example.json)
#   - Render Background Worker (Standard 2 GB RAM) / Docker / VPS
#
# Security:
#   - ZERO secrets embedded in image; inject SUPABASE_URL & SUPABASE_SECRET_KEY at runtime.
#   - Runs as non-root `node` user.
#   - Local liveness probe binds strictly to `127.0.0.1` (zero public HTTP attack surface).
# ==============================================================================

# Stage 1: Verified static FFmpeg 9.1 + FFprobe binaries (linux/amd64)
FROM mwader/static-ffmpeg:9.1 AS ffmpeg-bin

# Stage 2: Minimal Node.js 22 runtime + Linux TrueType fonts for drawtext & libass
FROM node:22-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
       ca-certificates \
       fontconfig \
       fonts-dejavu-core \
  && fc-cache -f \
  && rm -rf /var/lib/apt/lists/*

COPY --from=ffmpeg-bin /ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-bin /ffprobe /usr/local/bin/ffprobe
RUN chmod 755 /usr/local/bin/ffmpeg /usr/local/bin/ffprobe \
  && /usr/local/bin/ffmpeg -version \
  && /usr/local/bin/ffprobe -version

WORKDIR /app

# Install ONLY `@supabase/supabase-js` (no Next.js/React/devDependencies bloat)
COPY worker/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund \
  && npm cache clean --force

# Copy the single-source-of-truth modular FFmpeg worker script
COPY scripts/ffmpeg-worker.mjs ./scripts/ffmpeg-worker.mjs

# Dedicated non-root temp workspace (ephemeral; cleaned per job in `finally`)
RUN mkdir -p /tmp/shaa-ffmpeg-worker \
  && chown -R node:node /app /tmp/shaa-ffmpeg-worker

USER node

ENV NODE_ENV=production \
    FFMPEG_PATH=/usr/local/bin/ffmpeg \
    FFMPEG_FONT_FILE=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf \
    WORKER_TEMP_DIR=/tmp/shaa-ffmpeg-worker \
    WORKER_POLL_SECONDS=10 \
    WORKER_LEASE_SECONDS=300 \
    WORKER_SHUTDOWN_GRACE_SEC=25 \
    WORKER_HEALTH_PORT=8080

STOPSIGNAL SIGTERM

# Internal container liveness check (binds strictly to 127.0.0.1; never public)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.WORKER_HEALTH_PORT || 8080) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "scripts/ffmpeg-worker.mjs", "--poll=10"]
