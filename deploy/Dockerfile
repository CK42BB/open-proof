# SPDX-License-Identifier: AGPL-3.0-only
# OpenProof container image (identifiers: brand/brand.json → products.proof).
# Build from the repository root:  docker build -f deploy/Dockerfile -t oproof .
#
# The default image contains no video/audio codecs and no LibreOffice or Ghostscript
# (PRD ADR 0008). Admins who want them build a derived image; see docs/admin-guide.md.

# ---- Build stage ---------------------------------------------------------
FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build
# Toolchain for native modules (better-sqlite3) when no prebuilt binary matches.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /src

# Install dependencies first for better layer caching.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/brand/package.json packages/brand/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

# Produce a self-contained server bundle with production dependencies only.
# License texts ship with the image (AGPL, LGPL and Apache-2.0 notice obligations).
RUN pnpm --filter @opensuite/proof-server deploy --prod --legacy /out \
 && mkdir -p /out/web \
 && cp -r apps/web/dist /out/web/dist \
 && node scripts/check-licenses.mjs --write \
 && cp LICENSE NOTICE THIRD_PARTY_LICENSES.md /out/

# ---- Runtime stage -------------------------------------------------------
FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS runtime
LABEL org.opencontainers.image.title="OpenProof" \
      org.opencontainers.image.description="Self-hosted, open-source creative review and approval" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/CK42BB/open-proof"

ENV NODE_ENV=production \
    PORT=8081 \
    HOST=0.0.0.0 \
    OPROOF_DATA_DIR=/data \
    OPROOF_WEB_DIST=/app/web/dist

# Fonts for text in SVG files (resvg uses system fonts; it never fetches remote ones).
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-liberation2 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build --chown=node:node /out /app

RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/oproof \
 && chmod +x /usr/local/bin/oproof \
 && mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8081)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/dist/index.js"]
