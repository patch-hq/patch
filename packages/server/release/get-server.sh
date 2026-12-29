#!/bin/sh
# Installs a new Patch server: fetches the latest stable release's own installer and runs it,
# once the project's two keys have signed the release it is from.
#
#   curl -fsSL https://github.com/patch-hq/patch/releases/download/install-1/get-server.sh | sudo sh
#   curl -fsSL https://github.com/patch-hq/patch/releases/download/install-1/get-server.sh | sudo sh -s -- --domain patch.example.com
#
# The options are the installer's (install-server.sh). This file is published once, on a release
# that cannot be edited, so whoever can publish a release cannot change what a new server
# trusts (deploy.md § First installs).
set -eu

LATEST="https://github.com/patch-hq/patch/releases/latest/download"
# release/patch-release.pub and release/patch-stable.pub: a stable release is signed by both.
RELEASE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFPXqZj6Mp10QzST600xNrZ+BvJtkQkVKrQsgnvy68b2"
STABLE_KEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII3xSawXZnYniQ4gZ4tvbN3zo/pLh8aWtVK2EGuU0Sg9"

die() { printf 'get-server.sh: %s; nothing was installed\n' "$*" >&2; exit 1; }
fetch() { curl -fsSL "${LATEST}/$1" -o "${WORK}/$1" || die "could not download ${LATEST}/$1"; }

# Whether key $2 made signature number $1 of release.json.
signed_by() {
  awk -v n="$1" '/BEGIN SSH SIGNATURE/ { i++ } i == n' "${WORK}/release.json.sig" > "${WORK}/one.sig"
  printf 'patch-release %s\n' "$2" > "${WORK}/allowed_signers"
  ssh-keygen -Y verify -f "${WORK}/allowed_signers" -I patch-release -n patch-release \
    -s "${WORK}/one.sig" < "${WORK}/release.json" >/dev/null
}

# In a function, so that a download cut short runs nothing.
main() {
  WORK=$(mktemp -d)
  trap 'rm -rf "${WORK}"' EXIT
  ssh-keygen -Y 2>&1 </dev/null | grep -q -- '-Y verify' \
    || die "ssh-keygen from OpenSSH 8.1 or later is needed to check the release (install openssh-client)"
  fetch release.json
  fetch release.json.sig
  if ! signed_by 1 "${RELEASE_KEY}" || ! signed_by 2 "${STABLE_KEY}" \
    || ! grep -qxF '  "channel": "stable",' "${WORK}/release.json"; then
    die "the latest release is not signed as stable"
  fi
  fetch install.sh
  want=$(awk -F'"' '$2 == "install.sh" && $6 == "sha256" { print $8 }' "${WORK}/release.json")
  got=$(sha256sum "${WORK}/install.sh" | cut -d' ' -f1)
  [ "${got}" = "${want}" ] || die "install.sh is not the file the signed release names"
  sh "${WORK}/install.sh" "$@"
}
main "$@"
