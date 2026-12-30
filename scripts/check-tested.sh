#!/usr/bin/env bash
# Fails unless every test passed on the commit a build was made from. A dev release goes out
# without waiting for them (release.yml), so promote.yml asks before anything is approved.
#
#   bash scripts/check-tested.sh <dir with the build's release.json> <version>
#
# full-tests.yml is read as it is at that commit, whichever branch or tag it was run from.
set -euo pipefail
built=$(jq -re .gitSha "$1/release.json")
passed=$(bash "$(dirname "$0")/gh-retry.sh" api \
  "repos/$GITHUB_REPOSITORY/actions/workflows/full-tests.yml/runs?head_sha=$built&status=success&per_page=1" --jq .total_count)
if [ "$passed" = 0 ]; then
  echo "::error::the full tests have not passed on $built. Run them there, then promote again: gh workflow run full-tests.yml --ref v$2" >&2
  exit 1
fi
