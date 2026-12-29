#!/usr/bin/env bash
# Checks a folder of release files against the signed manifest in it, with the
# runner's own ssh-keygen and sha256sum and the committed public key.
#
#   bash scripts/check-release.sh <dir> <version>
#
# Every file in the folder must be one release.json was signed over. A stable release must also
# carry the stable key's signature, once release/patch-stable.pub names one.
set -euo pipefail
dir=$1 version=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for signer in release stable; do
  pub="release/patch-$signer.pub"
  [ -e "$pub" ] || continue
  awk '{ print "patch-release namespaces=\"patch-release\" " $1 " " $2 }' "$pub" > "$work/$signer"
done
cd "$dir"
signed_by() { ssh-keygen -Y verify -f "$work/$1" -I patch-release -n patch-release -s "$2" < release.json; }
signed_by release release.json.sig
if [ -e "$work/stable" ] && grep -qxF '  "channel": "stable",' release.json; then
  awk '/BEGIN SSH SIGNATURE/ { n++ } n == 2' release.json.sig > "$work/second.sig"
  signed_by stable "$work/second.sig"
fi
if ! grep -qxF "  \"version\": \"$version\"," release.json; then
  echo "release.json is not signed as version $version" >&2
  exit 1
fi
# release.json has one file to a line: "<name>": {"bytes":N,"sha256":"<hex>"}
signed() { awk -F'"' -v name="$1" '$2 == name && $6 == "sha256" { print $8 }' release.json; }
for f in *; do
  case "$f" in release.json | release.json.sig) continue ;; esac
  if [ "$(signed "$f")" != "$(sha256sum -- "$f" | cut -d' ' -f1)" ]; then
    echo "$f is not the file release.json was signed over" >&2
    exit 1
  fi
done
for f in patch-server.tar.gz install.sh install-host.sh web-bundle.json mobile-update.json; do
  if [ -z "$(signed "$f")" ]; then
    echo "release.json does not name $f" >&2
    exit 1
  fi
done
