#!/usr/bin/env bash
# Checks a folder of release files against the signed manifest in it, with the
# runner's own ssh-keygen and sha256sum and the committed public key.
#
#   bash scripts/check-release.sh <dir> <version> <namespace>
#
# Every file in the folder must be one release.json was signed over.
set -euo pipefail
dir=$1 version=$2 namespace=$3
signers=$(mktemp)
trap 'rm -f "$signers"' EXIT
awk -v ns="$namespace" '{ print "patch-release namespaces=\"" ns "\" " $1 " " $2 }' release/patch-release.pub > "$signers"
cd "$dir"
ssh-keygen -Y verify -f "$signers" -I patch-release -n "$namespace" -s release.json.sig < release.json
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
