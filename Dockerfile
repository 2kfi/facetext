# syntax=docker/dockerfile:1

# ---- build web UI ----
FROM node:22-alpine AS web-build
WORKDIR /build

# Web deps (lockfile lives in src/web)
COPY src/web/package.json src/web/package-lock.json ./src/web/
RUN cd src/web && npm ci --no-audit --no-fund

# Shared types (imported by web) + web source
COPY src/shared ./src/shared
COPY src/web ./src/web

# Same-origin defaults mean no API/WS URL baking is required for single-image hosting.
# Override at build time only if you serve the web from a different origin than the API.
ARG VITE_API_BASE_URL=
ARG VITE_WS_URL=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
ENV VITE_WS_URL=${VITE_WS_URL}

RUN cd src/web && npm run build

# ---- server runtime deps ----
FROM node:22-alpine AS server-deps
WORKDIR /deps
COPY src/server/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund

# ---- runtime (single image: API + WS + static web UI) ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Server (runs directly with Node type stripping; no TS build step)
COPY src/server/package.json ./src/server/package.json
COPY --from=server-deps /deps/node_modules ./src/server/node_modules
COPY src/server/src ./src/server/src
COPY src/server/migrations ./src/server/migrations

# Shared types (imported by server via ../../../shared/*.ts)
COPY src/shared ./src/shared

# Built web UI
COPY --from=web-build /build/src/web/dist ./src/web/dist

# Defaults for containerized single-host deployment (override via env / compose).
ENV PORT=3000
ENV WEB_DIST_DIR=/app/src/web/dist
ENV DB_PATH=/data/facetext.sqlite
ENV MEDIA_LOCAL_DIR=/data/media

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3000
CMD ["node", "--experimental-strip-types", "src/server/src/index.ts"]
