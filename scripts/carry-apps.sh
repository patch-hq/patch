#!/usr/bin/env bash
# Puts the desktop apps a release has no new build of into its folder: the ones in the
# last release, each file checked against that release's signature.
#
#   MAC_CHANGED=true|false LINUX_BUILT=true|false \
#     bash scripts/carry-apps.sh <assets-dir> <version being released>
#
# The Mac app follows in a run of its own (mac-app.yml), so the last one is always
# carried. It is complete for this release only when nothing inside it changed; the
# server reports it as pending until then.
set -euf -o pipefail
assets=$(cd "$1" && pwd) version=$2
root=$PWD
carried=$(mktemp -d)
trap 'rm -rf "$carried"' EXIT

prev=$(bash scripts/gh-retry.sh release list --repo "$GITHUB_REPOSITORY" --limit 100 --json tagName,isDraft \
  --jq '.[] | select(.isDraft | not) | .tagName | select(startswith("dev-"))' | sort -V | tail -1)
names=""
[ -z "$prev" ] || names=$(bash scripts/gh-retry.sh release view "$prev" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name')
cd "$carried"

fetch() {
  local name patterns=()
  for name in "$@"; do patterns+=(--pattern "$name"); done
  bash "$root/scripts/gh-retry.sh" release download "$prev" --repo "$GITHUB_REPOSITORY" --clobber "${patterns[@]}"
  for name in "$@"; do test -f "$name"; done
}
# carry <the app's json> <its update feed> <jq for the files that json names, the app first>
carry() {
  local files
  fetch release.json release.json.sig "$1" "$2"
  files=$(jq -re "$3" "$1")
  # One name to a word; `set -f` keeps them literal.
  fetch $files
  grep -qF "$(head -1 <<<"$files")" "$2"
}
if grep -qx desktop-latest.json <<<"$names"; then
  carry desktop-latest.json latest-mac.yml '.file, .file + ".blockmap", .dmg'
fi
if [ "$LINUX_BUILT" != true ]; then
  carry desktop-linux-latest.json latest-linux.yml .file
fi
[ -f release.json ] || { echo "no app to carry"; exit 0; }

(cd "$root" && bash scripts/check-release.sh "$carried" "${prev#dev-}")
rm release.json release.json.sig
if [ "$MAC_CHANGED" = false ]; then
  jq -c --arg release "$version" '.release = $release' desktop-latest.json > stamped
  mv stamped desktop-latest.json
fi
cp -a . "$assets/"
