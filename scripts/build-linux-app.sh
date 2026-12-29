#!/usr/bin/env bash
# Builds the Linux desktop app on a CI runner, starts it and checks its size. A release runs
# it (release.yml § linux-desktop), and so does a pull request that changes how the app is
# packaged (test.yml § desktop), so that what would fail the release fails there first.
#
#   bash scripts/build-linux-app.sh <dir>
#
# <dir> holds the linux-x64 host build the app carries, as build-host.mjs leaves it.
set -euo pipefail
host=$1
if [ ! -f "$host/host-latest.json" ]; then
  echo "no host build in $host" >&2
  exit 1
fi
# Where the desktop build looks for it, as `pnpm build:host` leaves it.
if [ "$host" != dist/host ]; then
  mkdir -p dist
  rm -rf dist/host
  cp -R "$host" dist/host
fi
# The host's own installer, which build-host.mjs puts beside its builds
# and the app's server hands to `curl …/api/daemon/install.sh | sh`.
cp packages/host/installer/curl-install.sh dist/host/install-host.sh
pnpm turbo build --filter=@patch/desktop... --output-logs=errors-only
pnpm --filter @patch/desktop dist

sudo apt-get install -y --no-install-recommends xvfb >/dev/null
image=$(ls packages/desktop/release/Patch-*-x86_64.AppImage)
chmod +x "$image"
# The runner has no FUSE and its kernel refuses Chromium's sandbox to
# unprivileged users; neither applies to what is being checked here.
APPIMAGE_EXTRACT_AND_RUN=1 PATCH_SMOKE_HOME="$RUNNER_TEMP/smoke-home" \
  xvfb-run -a node packages/desktop/scripts/smoke-first-run.mjs "$image" --no-sandbox

node scripts/check-app-size.mjs packages/desktop/release/linux-unpacked linux
