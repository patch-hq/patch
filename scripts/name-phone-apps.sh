#!/usr/bin/env bash
# Names the phone apps in a folder after the release they go into, and says so in their json.
#
#   bash scripts/name-phone-apps.sh <dir> <version being released>
#
# An installed app finds its new build in a release by the release's own version
# (apps/mobile/src/lib/updateCheck.ts), and the build a release carries is often an older one.
set -euo pipefail
cd "$1"
for json in android-latest.json android-voice-latest.json; do
  [ -f "$json" ] || continue
  file=$(jq -re .file "$json")
  to="${file%-*}-$2.apk"
  [ "$file" != "$to" ] || continue
  mv "$file" "$to"
  jq -c --arg file "$to" '.file = $file' "$json" > named
  mv named "$json"
done
