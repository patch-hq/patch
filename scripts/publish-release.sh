#!/usr/bin/env bash
# Puts a development release on GitHub in two steps, so that its large files are already
# there when it is signed.
#
#   bash scripts/publish-release.sh stage <version> <dir>
#     Makes a draft, which only people who can write to the repository see, hold exactly <dir>.
#     Staged again, it uploads what differs.
#     Removes the drafts of releases that were never published: a Mac app's only once it is hours
#     old, as the app before can still be on its way.
#   bash scripts/publish-release.sh publish <version> <dir>
#     Makes the draft hold exactly <dir>, the signed release, and publishes it.
#
# A release is complete when it is published and nothing changes its files afterwards. So a Mac
# app that lands later goes out in a release of its own, tagged dev-<the app's version>-mac:
# <version> is then "<the app's version>-mac", and <dir> the whole newest release with that app.
#
# Nothing in the draft is trusted: `publish` compares each file's size and the sha256 GitHub
# computed with the file in <dir>, uploads what differs or is missing and removes the rest.
#
# Another app's releases (sign-voice.yml puts Patch Voice's into its own repository) name their
# manifest and title in the environment: PUBLISH_MANIFEST (default release.json) and PUBLISH_TITLE
# (default Patch). GITHUB_REPOSITORY and GH_TOKEN say where, and the tag is expected to exist.
#
# Drafts are found by title. The two kinds are staged by workflows that can run at the same
# time, so each sees only its own.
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

case "$version" in *-mac) mac=true ;; *) mac=false ;; esac
# The newest hundred without their files. The REST list has every file of each, 12 MB a hundred:
# all of it takes over a minute.
drafts() {
  # shellcheck disable=SC2016 # GraphQL's own variables
  gh api graphql -f owner="${GITHUB_REPOSITORY%/*}" -f repo="${GITHUB_REPOSITORY#*/}" -f query='
    query($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        releases(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
          nodes { databaseId name isDraft createdAt }
        }
      }
    }' \
    --jq ".data.repository.releases.nodes[] | select(.isDraft and (.name | startswith(\"Staged \") and endswith(\"-mac\") == $mac)) | \"\(.databaseId) \(.name) \(if $mac and (.createdAt | fromdate) > now - 6 * 3600 then \"kept\" else \"left\" end)\"" > "$work/drafts"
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
  gh api --paginate "$api/$id/assets?per_page=100" \
    --jq '.[] | "\(.name) \(.size) \(.digest) \(.id)"' > "$work/held"
}
wanted() {
  (cd "$dir" && for f in *; do
    echo "$f $(wc -c < "$f" | tr -d ' ') sha256:$(sha256sum -- "$f" | cut -d' ' -f1)"
  done) | LC_ALL=C sort > "$work/wanted"
}
differs() { LC_ALL=C comm "$1" "$work/wanted" <(cut -d' ' -f1-3 "$work/held" | LC_ALL=C sort) | cut -d' ' -f1; }
# The largest file takes some twenty seconds, but often GitHub leaves one hanging for minutes. So
# each has a limit of its own, and the others go on meanwhile. After one runs out of time the next
# attempt has twice as long, in case GitHub is slow. What is left for `publish` is small.
limit=60
[ "$step" = stage ] || limit=30
upload_one() {
  local file=$1 limit=$2 to=$3 name status=0
  name=$(basename "$file")
  timeout "$limit" gh api -X POST "$to?name=$(jq -rn --arg name "$name" '$name | @uri')" \
    -H 'Content-Type: application/octet-stream' --input "$file" --silent || status=$?
  [ "$status" -ne 124 ] || echo "$name was not uploaded in $limit seconds" >&2
  return "$status"
}
export -f upload_one
upload() {
  # shellcheck disable=SC2016 # for the shell xargs starts
  printf '%s\0' "$@" | xargs -0 -n 1 -P 5 bash -c 'upload_one "$3" "$1" "$2"' _ \
    "$limit" "https://uploads.github.com/$api/$id/assets" || {
    ! grep -q "not uploaded in $limit seconds" "$work/error" || limit=$((limit * 2))
    return 1
  }
}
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
    upload "${missing[@]}" || return 1
    held || return 1
  fi
  diff "$work/wanted" <(cut -d' ' -f1-3 "$work/held" | LC_ALL=C sort) >&2
}

wanted
retry drafts
case "$step" in
  stage)
    while read -r old _ name left; do
      if [ "$left" != left ] || [ "$name" = "$version" ]; then continue; fi
      echo "removing the draft of $name"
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
    manifest=${PUBLISH_MANIFEST:-release.json}
    title=${PUBLISH_TITLE:-Patch}
    signed=$(jq -re .version "$dir/$manifest")
    sha=$(jq -re .gitSha "$dir/$manifest")
    body="Development build $signed of ${sha::8}"
    [ "$mac" = false ] || body+=", with the Mac app built in ${version%-mac}"
    retry gh api -X PATCH "$api/$id" -F draft=false -F prerelease=true -f name="$title $signed" \
      -f body="$body." --jq .html_url
    cut -d' ' -f1 "$work/wanted"
    ;;
  *)
    echo "unknown step: $step" >&2
    exit 64
    ;;
esac
