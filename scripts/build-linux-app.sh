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

bash scripts/check-deb.sh "$(ls packages/desktop/release/deb/Patch-*-amd64.deb)"

# Xvfb, and a keyring for the app to keep its sign-in in.
bash .github/actions/ci-setup/system-packages.sh
image=$(ls packages/desktop/release/Patch-*-x86_64.AppImage)
chmod +x "$image"
# The runner has no FUSE and its kernel refuses Chromium's sandbox to
# unprivileged users; neither applies to what is being checked here.
export APPIMAGE_EXTRACT_AND_RUN=1 PATCH_SMOKE_HOME="$RUNNER_TEMP/smoke-home"
node packages/desktop/node_modules/electron/install.js

# With a keyring the app starts, and an existing sign-in moves into it.
dbus-run-session -- bash -euo pipefail -c '
  printf ci | gnome-keyring-daemon --unlock --components=secrets >/dev/null
  store="--no-sandbox --password-store=gnome-libsecret"
  xvfb-run -a node packages/desktop/scripts/smoke-refuses-debugging.mjs "$1" $store
  driven=$(node packages/desktop/scripts/inspectable-copy.cjs "$1")
  xvfb-run -a node packages/desktop/scripts/smoke-first-run.mjs "$driven" $store
  for was in app cut older; do
    xvfb-run -a packages/desktop/node_modules/.bin/electron $store \
      packages/desktop/scripts/smoke-origin-carry.cjs "$was"
  done
' _ "$image"
# With none it says so and goes no further. The message stays up until it is answered.
said=$(XDG_CONFIG_HOME="$RUNNER_TEMP/no-keyring" timeout -k 5 30 \
  xvfb-run -a "$image" --no-sandbox --password-store=basic 2>&1 || true)
grep 'could not start: Patch keeps its sign-in in this computer’s keyring' <<<"$said" ||
  { echo "with no keyring the app did not say so:" >&2; echo "$said" >&2; exit 1; }

node scripts/check-app-size.mjs packages/desktop/release/linux-unpacked linux
