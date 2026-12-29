#!/usr/bin/env bash
# Fails unless the build in a folder may be published as the stable release now: its v tag is on
# its own commit, and it is newer than the release every new install downloads. promote.yml asks
# before the approval and again after it, as the approval can come days later.
#
#   bash scripts/check-promotion.sh <dir> <version>
set -euo pipefail
dir=$1 version=$2
retry() { bash "$(dirname "$0")/gh-retry.sh" "$@"; }
built=$(jq -re .gitSha "$dir/release.json")
tagged=$(retry api "repos/$GITHUB_REPOSITORY/git/ref/tags/v$version" --jq .object.sha)
if [ "$tagged" != "$built" ]; then
  echo "::error::v$version is on $tagged, but the build is of $built" >&2
  exit 1
fi
latest=$(retry api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
if [ "v$version" = "$latest" ] || [ "$(printf '%s\n' "$latest" "v$version" | sort -V | tail -n 1)" = "$latest" ]; then
  echo "::error::$latest is already out: v$version would move new installs back" >&2
  exit 1
fi
