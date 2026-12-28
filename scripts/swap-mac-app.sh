#!/usr/bin/env bash
# Puts a new Mac app into a published release, uploading only the files that changed.
#
#   bash scripts/swap-mac-app.sh <tag> <the release's release.json before> <dir>
#
# <dir> is the whole release as it is to be, signed again by sign-release.mjs. The app's two
# large files go up first, while the release is still out, under the names a stable release
# gives its website copies: servers never take those (STABLE_ALIAS_ASSETS in
# release-mirror.ts). The release is then a draft for the few seconds it takes to rename
# them and replace the small files, so that it is never seen half-changed.
set -euo pipefail
tag=$1 before=$2 dir=$3
api="repos/$GITHUB_REPOSITORY/releases"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
id=$(bash scripts/gh-retry.sh api "$api/tags/$tag" --jq .id)

waiting_name() {
  case "$1" in
    *-arm64.dmg) echo Patch-mac-arm64.dmg ;;
    *-arm64-mac.zip) echo Patch-mac-arm64.zip ;;
  esac
}
large=() small=("$dir/release.json" "$dir/release.json.sig")
while read -r name; do
  if [ -n "$(waiting_name "$name")" ]; then large+=("$name"); else small+=("$dir/$name"); fi
done < <(jq -r --slurpfile old "$before" \
  '.files | to_entries[] | select(.value.sha256 != $old[0].files[.key].sha256) | .key' "$dir/release.json")
[ "${#large[@]}" -gt 0 ] || { echo "the release already has this Mac app"; exit 0; }
jq -r --slurpfile new "$dir/release.json" '.files | keys[] | select($new[0].files[.] == null)' "$before" > "$work/gone"

mkdir "$work/large"
for name in "${large[@]}"; do ln -s "$(cd "$dir" && pwd)/$name" "$work/large/$(waiting_name "$name")"; done
bash scripts/gh-retry.sh release upload "$tag" "$work"/large/* --repo "$GITHUB_REPOSITORY" --clobber

assets() { gh api "$api/$id/assets?per_page=100" --jq '.[] | "\(.name) \(.id) \(.size)"' > "$work/assets"; }
id_of() { awk -v name="$1" '$1 == name { print $2 }' "$work/assets"; }
remove() {
  local asset
  asset=$(id_of "$1")
  [ -z "$asset" ] || gh api -X DELETE "$api/assets/$asset"
}
# Picks up wherever an attempt before it stopped.
swap() {
  local name waiting pids=() pid
  assets || return 1
  while read -r name; do remove "$name" & pids+=($!); done < "$work/gone"
  for name in "${large[@]}"; do
    waiting=$(id_of "$(waiting_name "$name")")
    [ -n "$waiting" ] || continue
    { remove "$name" && gh api -X PATCH "$api/assets/$waiting" -f name="$name" --silent; } & pids+=($!)
  done
  gh release upload "$tag" "${small[@]}" --repo "$GITHUB_REPOSITORY" --clobber & pids+=($!)
  local failed=0
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || return 1
  # Exactly the files that were signed, each at its size.
  assets || return 1
  diff <(cut -d' ' -f1,3 "$work/assets" | sort) \
    <(cd "$dir" && for f in *; do echo "$f $(wc -c < "$f" | tr -d ' ')"; done | sort)
}
retry() {
  local attempt
  for attempt in 1 2 3 4 5 6; do
    if "$@"; then return 0; fi
    sleep "$attempt"
  done
  return 1
}

retry gh api -X PATCH "$api/$id" -F draft=true --silent
if retry swap && retry gh api -X PATCH "$api/$id" -F draft=false -F prerelease=true --jq .html_url; then exit 0; fi
echo "::error::$tag is a draft and no longer published. Put the files of its release.json in it, then: gh api -X PATCH $api/$id -F draft=false" >&2
exit 1
