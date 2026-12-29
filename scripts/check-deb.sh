#!/usr/bin/env bash
# Checks the desktop .deb: it holds the polkit policy for the device check, takes no name in
# /usr/bin (which would be GNU patch's), and is a real package.
#
#   bash scripts/check-deb.sh <file.deb>
set -euo pipefail
deb=$1
size=$(wc -c < "$deb")
[ "$size" -gt 10000000 ] || { echo "$deb is only $size bytes" >&2; exit 1; }
list=$(dpkg-deb -c "$deb")
grep -q ' \./usr/share/polkit-1/actions/dev\.patchhq\.app\.check\.policy$' <<<"$list" ||
  { echo "$deb does not install the polkit policy" >&2; exit 1; }
scripts=$(dpkg-deb -I "$deb" postinst 2>/dev/null || true)
if grep -Eq ' \./usr/(s?bin)/' <<<"$list" || grep -q '/usr/bin' <<<"$scripts"; then
  echo "$deb puts something in /usr/bin" >&2
  exit 1
fi
[ "$(dpkg-deb -f "$deb" Package)" = patchhq ] || { echo "$deb is not named patchhq" >&2; exit 1; }
echo "check-deb: $deb ok ($size bytes)"
