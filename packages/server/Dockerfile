# syntax=docker/dockerfile:1.7
# patch-server image — NOT USED IN PRODUCTION.
#
# The server now runs as a native systemd user service (patch-server.service)
# on the host. Releases are built and published by GitHub Actions
# (.github/workflows/release.yml) and installed by the server itself.
#
# This Dockerfile is retained for reference and local experimentation only.

# ───────── Stage 1: builder ─────────────────────────────────────────────
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS builder
RUN apk add --no-cache git
WORKDIR /repo

# corepack runs the pnpm package.json pins.
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable

# Fetch every package in the lockfile before the source arrives, so this layer
# is cached until one of these files changes, with no per-package manifest list to drift.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm fetch

# Build identity. Declared BEFORE the build because the web build stamps these
# into the SPA bundle + its version.json (spec/11 § Version reporting). Exported
# as ENV so scripts/version.mjs reads them straight from the environment rather
# than deriving from `git` — the image must not depend on .git being in the
# build context to know what it is.
ARG PATCH_GIT_SHA
ARG PATCH_VERSION
ARG PATCH_BUILT_AT
ARG PATCH_SERVER_SHA
RUN test -n "$PATCH_GIT_SHA" || (echo "PATCH_GIT_SHA build-arg required" && exit 1)
RUN test -n "$PATCH_VERSION" || (echo "PATCH_VERSION build-arg required" && exit 1)
ENV PATCH_GIT_SHA=${PATCH_GIT_SHA}
ENV PATCH_VERSION=${PATCH_VERSION}
ENV PATCH_BUILT_AT=${PATCH_BUILT_AT}
ENV PATCH_SERVER_SHA=${PATCH_SERVER_SHA}

COPY . .
# Install, build the server and the web SPA with the workspace packages they depend on, and
# package them. One layer that keeps only the result: every code change stores a new copy of
# what is left here.
RUN pnpm install --frozen-lockfile --offline \
  && pnpm --filter "@patch/server..." --filter "@patch/web..." build \
  && pnpm --filter @patch/server deploy --prod --legacy /out/server \
  && mkdir -p /out/web && cp -r packages/web/dist /out/web/dist \
  && find /repo -mindepth 1 -delete

# ───────── Stage 2: runtime ─────────────────────────────────────────────
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS runtime
RUN apk add --no-cache tini
WORKDIR /app

ENV NODE_ENV=production
ARG PATCH_GIT_SHA
ARG PATCH_VERSION
ARG PATCH_BUILT_AT
ARG PATCH_SERVER_SHA
ENV PATCH_GIT_SHA=${PATCH_GIT_SHA}
ENV PATCH_VERSION=${PATCH_VERSION}
ENV PATCH_BUILT_AT=${PATCH_BUILT_AT}
ENV PATCH_SERVER_SHA=${PATCH_SERVER_SHA}
ENV PATCH_WEB_DIST=/app/web/dist

COPY --from=builder /out/server /app
COPY --from=builder /out/web/dist /app/web/dist

# A container has no key store of its own, so the keys that lock the data folder
# are kept in this folder (spec/01 § Starting with no settings). Mount a volume
# here, apart from the data volume, or the keys go with the container.
ENV PATCH_KEY_DIR=/keys
RUN mkdir -m 700 /keys
VOLUME /keys

ENV PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:3000/api/healthz || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--disable-sigusr1", "dist/index.js"]
