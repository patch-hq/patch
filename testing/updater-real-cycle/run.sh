#!/bin/sh
# Real update cycle on a signed test copy (bundle id dev.patchhq.updatertest), never the installed Patch.
#   run.sh build              build v1 and v2 (about 12 min each: signing is slow)
#   run.sh cycle              v1 stages v2 from a local feed, then Restart installs and relaunches it
#   run.sh handover a|b       Restart with ShipIt frozen, then open a second copy: a = ShipIt finishes,
#                             b = person opens anyway after the long wait
#   run.sh failed             Restart when ShipIt cannot replace the app: the window says so and offers to open Patch
# The app takes its server from its first run, not from the environment: connect the copy to a server on
# http://127.0.0.1:18765 that also publishes a signed release before a cycle can finish.
# Needs UT_SIGN_IDENTITY (a code-signing identity in the keychain). State lives in $UT_WORK.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=${UT_WORK:-/tmp/patch-updater-cycle}; export UT_WORK=$WORK
LABEL=dev.patchhq.updatertest.ShipIt
UD="$HOME/Library/Application Support/patch-updatertest"
# The fake osascript comes first on PATH so no dialog or window reaches the screen. `open` passes the
# caller's env, which would override the app's own, hence env -i.
CLEAN="env -i HOME=$HOME PATH=$HERE/bin:/usr/bin:/bin UT_WORK=$WORK"
mkdir -p "$WORK"

shipit_pid() { launchctl list "$LABEL" 2>/dev/null | grep '"PID"' | tr -dc '0-9'; }

reset() {
  pkill -f "$HERE/feed.mjs"; pkill -x PatchUT; sleep 2
  chflags -R nouchg "$WORK/inst" 2>/dev/null
  rm -rf "$UD" "$WORK/feed" "$WORK/inst" 2>/dev/null
  # A failed install can leave a bundle ShipIt owns that cannot be deleted; move it aside.
  [ -e "$WORK/inst" ] && mv "$WORK/inst" "$WORK/stale.$$"
  mkdir -p "$WORK/feed" "$WORK/inst"
  cp "$WORK"/v2/PatchUT-*-arm64-mac.zip* "$WORK/v2/latest-mac.yml" "$WORK/feed/"
  echo '{"build":"current"}' > "$WORK/feed/status.json"
  cp -R "$WORK/v1/mac-arm64/PatchUT.app" "$WORK/inst/"
  : > "$WORK/cmd.txt"; : > "$WORK/osascript.log"
  (SERVER_VERSION=1.1.9002 nohup node "$HERE/feed.mjs" "$WORK/feed" 18765 > "$WORK/feed.log" 2>&1 &)
  sleep 1
  $CLEAN open -g -j "$WORK/inst/PatchUT.app"
  for _ in $(seq 1 60); do
    tr -d '\0' < "$WORK/feed.log" | grep -a STATE | tail -1 | grep -q '"restart":"ready"' && return 0
    sleep 1
  done
  echo "not ready: v1 never staged v2 (see $WORK/feed.log)"; return 1
}

case "${1:-}" in
  build)
    cd "$HERE/../.." && pnpm --filter @patch/desktop build || exit 1
    node "$HERE/mkapp.cjs" 1.1.9001 "$WORK/v1" > "$WORK/build-v1.log" 2>&1 &
    until grep -q signing "$WORK/build-v1.log"; do sleep 2; done   # both write dist/, so v2 starts once v1 has read it
    node "$HERE/mkapp.cjs" 1.1.9002 "$WORK/v2" > "$WORK/build-v2.log" 2>&1 &
    wait ;;
  cycle)
    reset || exit 1
    echo install > "$WORK/cmd.txt"
    for _ in $(seq 1 90); do
      [ "$(plutil -extract CFBundleShortVersionString raw "$WORK/inst/PatchUT.app/Contents/Info.plist")" = 1.1.9002 ] && pgrep -x PatchUT >/dev/null && break
      sleep 1
    done
    sleep 8   # the window closes once the new app is up
    echo "--- window and dialogs"; cat "$WORK/osascript.log"
    echo "--- update log"; cut -c1-170 "$UD/update-log.jsonl" | tail -4
    grep -q "WINDOW open: Updating Patch" "$WORK/osascript.log" && grep -q "WINDOW closed" "$WORK/osascript.log" \
      && [ "$(plutil -extract CFBundleShortVersionString raw "$WORK/inst/PatchUT.app/Contents/Info.plist")" = 1.1.9002 ] \
      && echo "OK: window up for the install, closed when 1.1.9002 was back" || { echo "FAILED"; exit 1; } ;;
  handover)
    reset || exit 1
    pid=$(shipit_pid); echo "freezing ShipIt ($pid) so the install cannot finish"; kill -STOP "$pid"
    echo "Keep waiting" > "$WORK/answer.txt"; echo install > "$WORK/cmd.txt"
    for _ in $(seq 1 30); do pgrep -x PatchUT >/dev/null || break; sleep 1; done
    pgrep -x PatchUT >/dev/null && { echo "app did not quit"; kill -CONT "$pid"; exit 1; }
    env -i HOME="$HOME" PATH="$HERE/bin:/usr/bin:/bin" UT_WORK="$WORK" \
      "$WORK/inst/PatchUT.app/Contents/MacOS/PatchUT" > "$WORK/second.out" 2>&1 &
    sleep 6; echo "second copy: [$(pgrep -x PatchUT | tr '\n' ' ')] (empty = it handed over and quit)"
    case "${2:-a}" in
      a) sleep 5; kill -CONT "$pid"; sleep 14 ;;
      b) sleep 125; echo "Open Patch anyway" > "$WORK/answer.txt"; sleep 125; kill -CONT "$pid" 2>/dev/null; sleep 8 ;;
    esac
    echo "--- window and dialogs"; cat "$WORK/osascript.log"
    echo "--- update log"; cut -c1-170 "$UD/update-log.jsonl" | tail -6
    echo "--- app now: [$(pgrep -x PatchUT | tr '\n' ' ')]" ;;
  failed)
    reset || exit 1
    chflags uchg "$WORK/inst"   # ShipIt cannot swap the bundle in a locked folder
    echo install > "$WORK/cmd.txt"
    sleep 45
    chflags nouchg "$WORK/inst"
    echo "--- window and dialogs"; cat "$WORK/osascript.log"
    echo "--- update log"; cut -c1-170 "$UD/update-log.jsonl" | tail -4
    echo "--- ShipIt"; grep -a "Beginning\|completed\|Aborting\|rror" ~/Library/Caches/$LABEL/ShipIt_stderr.log | tail -3 | cut -c1-150
    grep -q "could not finish updating" "$WORK/osascript.log" && grep -q "WINDOW closed" "$WORK/osascript.log" \
      && echo "OK: window closed, failure said so, Patch offered" || { echo FAILED; exit 1; } ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
