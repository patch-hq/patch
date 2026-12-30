#!/usr/bin/env bash
# Puts the apps into a release's folder: the ones in the last release, each file
# checked against that release's signature.
#
#   MAC_CHANGED=true|false bash scripts/carry-apps.sh <assets-dir> <version being released>
#
# New ones follow in a run of their own (mac-app.yml), so the last are always
# carried. The Mac's is complete for this release only when nothing inside it changed; the
# server reports it as pending until then.
set -euf -o pipefail
assets=$(cd "$1" && pwd) version=$2
root=$PWD
carried=$(mktemp -d)
trap 'rm -rf "$carried"' EXIT

newest=$(bash scripts/newest-release.sh)
prev=${newest% *}
names=""
[ -z "$prev" ] || names=$(bash scripts/gh-retry.sh release view "$prev" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')
cd "$carried"

fetch() {
  local name patterns=()
  for name in "$@"; do patterns+=(--pattern "$name"); done
  bash "$root/scripts/gh-retry.sh" release download "$prev" --repo "$GITHUB_REPOSITORY" --clobber "${patterns[@]}"
  for name in "$@"; do test -f "$name"; done
}
# carry <the app's json> <jq for the files that json names, the app first> [its update feed]
carry() {
  local files
  grep -qx "$1" <<<"$names" || return 0
  fetch release.json release.json.sig "$1" ${3+"$3"}
  files=$(jq -re "$2" "$1")
  # One name to a word; `set -f` keeps them literal.
  fetch $files
  [ -z "${3-}" ] || grep -qF "$(head -1 <<<"$files")" "$3"
}
carry desktop-latest.json '.file, .file + ".blockmap", .dmg' latest-mac.yml
# A release from before the .deb names none, and carries none.
carry desktop-linux-latest.json '.file, (.deb // empty)' latest-linux.yml
for app in android android-voice tv; do carry "$app-latest.json" .file; done
[ -f release.json ] || { echo "no app to carry"; exit 0; }

(cd "$root" && bash scripts/check-release.sh "$carried" "${newest#* }")
rm release.json release.json.sig
if [ "$MAC_CHANGED" = false ]; then
  jq -c --arg release "$version" '.release = $release' desktop-latest.json > stamped
  mv stamped desktop-latest.json
fi
bash "$root/scripts/name-phone-apps.sh" . "$version"
cp -a . "$assets/"
