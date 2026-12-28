#!/usr/bin/env bash
# Puts a development release on GitHub in two steps, so that its large files are already
# there when it is signed.
#
#   bash scripts/publish-release.sh stage <version> <dir>
#     Uploads <dir> to a draft, which only people who can write to the repository see.
#     Removes the drafts of releases that were never published.
#   bash scripts/publish-release.sh publish <version> <dir>
#     Makes the draft hold exactly <dir>, the signed release, and publishes it.
#
# Nothing in the draft is trusted: `publish` compares each file's size and the sha256 GitHub
# computed with the file in <dir>, uploads what differs or is missing and removes the rest.
#
# Drafts are found by title. While mac-app.yml swaps an app in, a published release is
# briefly a draft too (swap-mac-app.sh), and that one must never be taken for one of these.
set -euo pipefail
step=$1 version=$2 dir=$3
tag="dev-$version"
api="repos/$GITHUB_REPOSITORY/releases"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Uploads time out, and the releases API can answer 500 for minutes at a time.
retry() {
  local wait
  for wait in 2 10 30 60 120 0; do
    if "$@" 2> "$work/error"; then return 0; fi
    cat "$work/error" >&2
    if grep -q 'HTTP 403' "$work/error"; then
      echo "::error::GitHub refused this workflow's token permission to $step $tag; retrying cannot change that" >&2
      exit 1
    fi
    sleep "$wait"
  done
  echo "::error::could not $step $tag" >&2
  exit 1
}

drafts() {
  gh api "$api?per_page=100" \
    --jq '.[] | select(.draft and (.name | startswith("Staged "))) | "\(.id) \(.name)"' > "$work/drafts"
}
# The id of this version's draft, or nothing.
draft() { awk -v version="$version" '$3 == version { print $1 }' "$work/drafts"; }
# One made by an attempt whose answer was lost is used, not made twice.
create() {
  drafts || return 1
  [ -z "$(draft)" ] || return 0
  gh api -X POST "$api" -f tag_name="$tag" -f name="Staged $version" -F draft=true -F prerelease=true \
    --jq '"\(.id) \(.name)"' > "$work/drafts"
}
delete() { gh api -X DELETE "$api/$1"; }

# "<name> <size> sha256:<hex>" for each file, as GitHub has them and as they are to be.
held() {
  gh api "$api/$id/assets?per_page=100" \
    --jq '.[] | "\(.name) \(.size) \(.digest) \(.id)"' > "$work/held"
}
wanted() {
  (cd "$dir" && for f in *; do
    echo "$f $(wc -c < "$f" | tr -d ' ') sha256:$(sha256sum -- "$f" | cut -d' ' -f1)"
  done) | LC_ALL=C sort > "$work/wanted"
}
differs() { LC_ALL=C comm "$1" "$work/wanted" <(cut -d' ' -f1-3 "$work/held" | LC_ALL=C sort) | cut -d' ' -f1; }
# Picks up wherever an attempt before it stopped.
fill() {
  local name missing=()
  held || return 1
  while read -r name; do
    delete "assets/$(awk -v name="$name" '$1 == name { print $4 }' "$work/held")" || return 1
  done < <(differs -13)
  while read -r name; do missing+=("$dir/$name"); done < <(differs -23)
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "uploading ${#missing[@]} of $(wc -l < "$work/wanted" | tr -d ' ') files"
    gh release upload "$tag" "${missing[@]}" --repo "$GITHUB_REPOSITORY" --clobber || return 1
    held || return 1
  fi
  diff "$work/wanted" <(cut -d' ' -f1-3 "$work/held" | LC_ALL=C sort) >&2
}

wanted
retry drafts
case "$step" in
  stage)
    while read -r old name; do
      echo "removing the draft \"$name\""
      retry delete "$old"
    done < "$work/drafts"
    retry create
    id=$(draft)
    retry fill
    ;;
  publish)
    id=$(draft)
    if [ -z "$id" ]; then
      echo "::error::no draft of $tag: the job that uploads it has to run again" >&2
      exit 1
    fi
    retry fill
    retry gh api -X PATCH "$api/$id" -F draft=false -F prerelease=true -f name="Patch $version" \
      -f body="Development build $version of ${GITHUB_SHA::8}." --jq .html_url
    cut -d' ' -f1 "$work/wanted"
    ;;
  *)
    echo "unknown step: $step" >&2
    exit 64
    ;;
esac
