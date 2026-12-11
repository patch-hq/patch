#!/usr/bin/env bash
# Run `gh "$@"`, retrying a few times: GitHub's API returns the odd 502/503.
# Still fails loudly once the attempts are used up.
set -uo pipefail
for attempt in 1 2 3 4; do
  if gh "$@"; then exit 0; fi
  [ "$attempt" -lt 4 ] && { echo "gh $1 $2 failed (attempt $attempt), retrying" >&2; sleep $((attempt * 5)); }
done
echo "gh $1 $2 failed after 4 attempts" >&2
exit 1
