#!/bin/sh
# Install route 1 (spec/02 § Installation): a single shell command, on any
# host that has a shell.
#
#   curl -fsSL https://<server>/api/daemon/install.sh | PATCH_JOIN_CODE='<code>' sh
#
# `PATCH_JOIN_CODE` is the code in an Add a computer or server command. It is read from the
# environment and never taken as an argument, which every user of the machine can read. When the server
# has no public address the code names a relay instead, and this script is the
# release's own copy (`.../releases/download/<release>/install-host.sh`): it
# fetches the host build from that release, and the installer then registers
# and keeps connecting through the relay.
#
# It works out what host it is on, fetches that host's artifact from the
# server that served this script, checks it against the release.json the
# project's release key signed, unpacks it and hands over to the artifact's own
# installer. It needs a shell, curl (or wget), tar and ssh-keygen.
#
# NO FALLBACK: an unknown platform, a missing artifact, a signature that does
# not verify or a digest mismatch stops here rather than installing it.
set -eu

SERVER_URL="${PATCH_SERVER_URL:-@@PATCH_SERVER_URL@@}"
RELEASE_REPO="patch-hq/patch"
JOIN="${PATCH_JOIN_CODE:-}"
for a in "$@"; do
  case "$a" in
    --join | --code)
      echo "patch install: a code is no longer taken on the command line, where other users of this machine can read it. Copy a fresh command from Add a computer or server and run it as it is." >&2
      exit 64
      ;;
    --server) NEXT_IS_SERVER=1 ;;
    *)
      if [ "${NEXT_IS_SERVER:-0}" = "1" ]; then SERVER_URL="$a"; NEXT_IS_SERVER=0; fi
      ;;
  esac
done

# A code that names a relay carries the release to fetch from (`rel=`); the
# host build then comes from that release rather than from the server.
RELEASE=""
case "$JOIN" in
  patch-pair://*relay=*)
    RELEASE=$(printf '%s' "$JOIN" | sed -n 's/.*[?&]rel=\([^&]*\).*/\1/p')
    if [ -z "$RELEASE" ]; then
      echo "patch install: this code names no release to install from. Copy a fresh command." >&2
      exit 64
    fi
    SERVER_URL="relay"
    ;;
esac

case "$SERVER_URL" in
  @@*|'') echo "patch install: no server URL. Pass --server <url> or set PATCH_SERVER_URL." >&2; exit 64 ;;
esac

# What is downloaded from the server is run, and the host then sends it its key:
# the address is TLS, or on this computer. The installer applies the same rule
# (src/serverAddress.ts); it is repeated here because this runs before it exists.
SERVER_HOST=$(printf '%s' "$SERVER_URL" | sed -n 's|^http://\(\[[^]]*\]\)\{0,1\}\([^:/]*\).*$|\1\2|p')
case "$SERVER_URL" in
  relay|https://*) ;;
  *)
    if ! printf '%s' "$SERVER_HOST" | grep -Eq '^(localhost|\[::1\]|127(\.[0-9]{1,3}){3})$' \
      && [ "${PATCH_ALLOW_PLAIN_HTTP_SERVER:-}" != "1" ]; then
      echo "patch install: server address $SERVER_URL is refused: it is unencrypted and not on this computer, so what is installed and this host's key would cross the network readable. Use an https:// address. To allow this address anyway, run this again with PATCH_ALLOW_PLAIN_HTTP_SERVER=1 set." >&2
      exit 78
    fi
    ;;
esac

case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux) OS=linux ;;
  *) echo "patch install: patch installs on macOS and Linux, not $(uname -s)" >&2; exit 65 ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x64 ;;
  *) echo "patch install: unsupported host architecture $(uname -m)" >&2; exit 65 ;;
esac
TARGET="$OS-$ARCH"

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$1"
  else
    echo "patch install: neither curl nor wget is available" >&2
    exit 69
  fi
}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

if [ -n "$RELEASE" ]; then
  BASE="https://github.com/$RELEASE_REPO/releases/download/$RELEASE"
  SIGNED="$BASE"
  echo "patch install: this host is $TARGET; installing $RELEASE"
else
  BASE="$SERVER_URL/api/daemon"
  SIGNED="$SERVER_URL/api/host"
  echo "patch install: this host is $TARGET; asking $SERVER_URL what to install"
fi

# The project's release key (release/patch-release.pub). Whoever serves the
# download is not trusted: only what this key signed is installed.
RELEASE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFPXqZj6Mp10QzST600xNrZ+BvJtkQkVKrQsgnvy68b2"

# Fetches release.json and its signature from $1 and stops unless the release
# key signed it. Everything installed is then checked against that file.
verified_release() {
  if ! ssh-keygen -Y 2>&1 </dev/null | grep -q -- '-Y verify'; then
    echo "patch install: ssh-keygen from OpenSSH 8.1 or later is needed to check the release signature, and this host does not have it" >&2
    exit 69
  fi
  fetch "$1/release.json" "$TMP/release.json"
  fetch "$1/release.json.sig" "$TMP/release.json.sig"
  printf 'patch-release %s\n' "$RELEASE_KEY" > "$TMP/allowed_signers"
  if ! ssh-keygen -Y verify -f "$TMP/allowed_signers" -I patch-release -n patch-release \
    -s "$TMP/release.json.sig" < "$TMP/release.json" >/dev/null; then
    echo "patch install: release.json from $1 is not signed by the Patch release key; nothing was installed" >&2
    exit 65
  fi
}

# Field $3 of entry $2 in block $1 of the verified release.json, which holds
# one entry to a line.
release_field() {
  awk -v block="\"$1\":" -v entry="    \"$2\": {" -v field="\"$3\":\"" '
    /^  "/ { inblock = ($1 == block) }
    inblock && index($0, entry) == 1 {
      at = index($0, field)
      if (at) { rest = substr($0, at + length(field)); print substr(rest, 1, index(rest, "\"") - 1) }
      exit
    }
  ' "$TMP/release.json"
}

verified_release "$SIGNED"

# The key signs every build, and a release's files can be replaced: the version signed
# must be the one the code names.
if [ -n "$RELEASE" ]; then
  VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$TMP/release.json")
  case "$RELEASE" in
    "dev-$VERSION" | "v$VERSION") ;;
    *)
      echo "patch install: release $RELEASE is signed as $VERSION; nothing was installed" >&2
      exit 65
      ;;
  esac
fi

HOST_LINE="    {\"target\":\"$TARGET\",\"file\":\""
FILE=$(awk -v line="$HOST_LINE" '
  index($0, line) == 1 { rest = substr($0, length(line) + 1); print substr(rest, 1, index(rest, "\"") - 1); exit }
' "$TMP/release.json")
if [ -z "$FILE" ]; then
  echo "patch install: this release has no host build for $TARGET" >&2
  exit 65
fi
DIGEST=$(release_field files "$FILE" sha256)
if [ -z "$DIGEST" ]; then
  echo "patch install: the signed release.json does not list $FILE; nothing was installed" >&2
  exit 65
fi

echo "patch install: downloading $FILE"
fetch "$BASE/$FILE" "$TMP/$FILE"

if command -v shasum >/dev/null 2>&1; then
  GOT=$(shasum -a 256 "$TMP/$FILE" | cut -d' ' -f1)
elif command -v sha256sum >/dev/null 2>&1; then
  GOT=$(sha256sum "$TMP/$FILE" | cut -d' ' -f1)
else
  echo "patch install: no sha256 tool available to verify the download" >&2
  exit 69
fi
if [ "$GOT" != "$DIGEST" ]; then
  echo "patch install: $FILE is not the file the signed release names; nothing was installed" >&2
  echo "  expected $DIGEST" >&2
  echo "  got      $GOT" >&2
  exit 65
fi
echo "patch install: signature and digest verified"

tar -xzf "$TMP/$FILE" -C "$TMP"
UNPACKED=$(find "$TMP" -maxdepth 1 -type d -name 'patch-host-*' | head -n 1)
if [ -z "$UNPACKED" ]; then
  echo "patch install: the artifact did not unpack as expected" >&2
  exit 65
fi

PATCH_JOIN_DOWNLOAD_BYTES=$(wc -c < "$TMP/$FILE" | tr -d ' ')
export PATCH_JOIN_DOWNLOAD_BYTES
if [ -n "$RELEASE" ]; then
  exec "$UNPACKED/install" "$@"
fi
exec "$UNPACKED/install" --server "$SERVER_URL" "$@"
