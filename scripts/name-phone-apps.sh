#!/usr/bin/env bash
# Names the phone app in a folder after the release they go into, and says so in its json.
#
#   bash scripts/name-phone-apps.sh <dir> <version being released>
#
# An installed app finds its new build in a release by the release's own version
# (apps/mobile/src/lib/updateCheck.ts), and the build a release carries is often an older one.
set -euo pipefail
cd "$1"
json=android-latest.json
if [ -f "$json" ]; then
  file=$(jq -re .file "$json")
  to="${file%-*}-$2.apk"
  if [ "$file" != "$to" ]; then
    mv "$file" "$to"
    jq -c --arg file "$to" '.file = $file' "$json" > named
    mv named "$json"
  fi
fi
