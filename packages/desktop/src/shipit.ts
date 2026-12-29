// Squirrel.Mac installs an update in a helper of its own, ShipIt, that outlives
// the app. It aborts ("App Still Running Error") if any copy of the app is
// running when it swaps the bundle, and it relaunches the app itself when done.
// So a copy opened while it works must not stay up and must not start its own
// update: it hands over to a small script that says what is happening and exits.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionAtMost } from './updater';

/** The launchd job Squirrel registers for the installer of the app with this bundle id. */
export const shipItLabel = (bundleId: string): string => `${bundleId}.ShipIt`;

/** Given to a copy the person chose to open while the installer runs; it skips the hand-over. */
export const OPEN_WHILE_INSTALLING_ARG = '--open-while-installing';

/** How long the helper waits before telling the person the installer is taking long. */
export const HANDOVER_WAIT_SECONDS = 120;

/** launchd lists a PID for the installer's job only while the installer runs. */
export function installerRunning(
  label: string,
  run: (cmd: string, args: string[]) => string | null = launchctl,
): boolean {
  return /"PID"\s*=\s*\d+/.test(run('/bin/launchctl', ['list', label]) ?? '');
}

function launchctl(cmd: string, args: string[]): string | null {
  const probe = spawnSync(cmd, args, { encoding: 'utf8' });
  return probe.status === 0 ? probe.stdout : null;
}

/**
 * Whether this copy must stand aside for the installer. A copy that already runs the
 * staged version is the relaunch (the installer's job lingers a moment after it
 * starts us), so it carries on; any other copy opened while the installer works
 * would make it abort.
 */
export function mustYield(
  label: string,
  runningVersion: string,
  stagedVersion: string | null,
  run?: (cmd: string, args: string[]) => string | null,
): boolean {
  if (!installerRunning(label, run)) return false;
  return !(stagedVersion !== null && versionAtMost(stagedVersion, runningVersion));
}

export function bundleIdOf(bundlePath: string): string {
  const probe = spawnSync(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleIdentifier', 'raw', `${bundlePath}/Contents/Info.plist`],
    { encoding: 'utf8' },
  );
  if (probe.status !== 0) {
    throw new Error(`cannot read the bundle id of ${bundlePath}: ${probe.stderr}`);
  }
  return probe.stdout.trim();
}

// The one "Patch is updating" window, for both ways of waiting on the installer: the
// person pressed Restart (the shell starts it before it quits) or a copy was opened
// while the installer works (that copy starts it and exits). It is a detached script
// so it outlives the app, and it closes itself once the app is back.
//
// The window is update-window/window.js run by osascript, showing update-window.html.
// The installer replaces the bundle they ship in, so they run from a copy the script
// deletes when it ends. What goes wrong in the window is in ~/Library/Logs/<label>.log.
const WINDOW_FILES = ['window.js', 'update-window.html', 'fraunces.woff2', 'figtree.woff2'];

// Waits while the old app is still quitting ($5, 0 for none) or ShipIt holds its PID,
// then checks the bundle really is the version expected ($6, empty to skip), opens
// Patch (ShipIt relaunches it after a Restart but not after an install triggered by a
// quit, so opening is harmless either way) and waits for it before closing the window.
// Only one runs at a time: a second one (a copy opened mid-restart) leaves the first to it.
// Arguments, not interpolation: $1 label, $2 app, $3 seconds before the long-wait
// question, $4 the flag for opening anyway, $5 old pid, $6 expected version,
// $7 the state the window opens in, $8 the folder holding the window's files.
export const UPDATING_SCRIPT = `
label=$1 app=$2 wait=$3 flag=$4 oldpid=$5 version=$6 state=$7 files=$8
trap 'rm -rf "$files"' EXIT
lock="$HOME/Library/Caches/$label.updating"
if [ -f "$lock" ] && kill -0 "$(cat "$lock")" 2>/dev/null; then exit 0; fi
echo $$ > "$lock"
win=
hide() { if [ -n "$win" ]; then kill "$win" 2>/dev/null; wait "$win" 2>/dev/null; fi; win=; }
show() { hide; osascript -l JavaScript "$files/window.js" "$files" "$1" >"$files/answer" 2>>"$HOME/Library/Logs/$label.log" & win=$!; }
trap 'hide; rm -rf "$files" "$lock"' EXIT
busy() { { [ "$oldpid" -gt 0 ] && kill -0 "$oldpid" 2>/dev/null; } || launchctl list "$label" 2>/dev/null | grep -q '"PID"'; }
show "$state"
waited=0
while busy; do
  waited=$((waited + 1))
  if [ "$waited" -eq "$wait" ]; then show long-wait; fi
  case "$(cat "$files/answer")" in
    open) open "$app" --args "$flag"; exit ;;
    wait) waited=0; show "$state" ;;
  esac
  sleep 1
done
sleep 1
if [ -n "$version" ] && [ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist" 2>/dev/null)" != "$version" ]; then
  show failed
  wait "$win"
  open "$app"
  exit
fi
sleep 1
open "$app"
for _ in $(seq 1 30); do
  pgrep -f "$app/Contents/MacOS/" >/dev/null && break
  sleep 1
done
`;

export interface UpdateWindow {
  label: string;
  bundlePath: string;
  waitSeconds: number;
  /** The running app that is about to quit, or 0 when it is already on its way out. */
  appPid: number;
  /** The version the bundle must have afterwards; empty when it is not known. */
  expectedVersion: string;
  /** What the window says while it waits: the app is restarting, or was opened mid-install. */
  state: 'updating' | 'finishing';
}

/** Start the window and its waiting script, detached so they survive this copy quitting. */
export function showUpdateWindow(w: UpdateWindow): number {
  const files = mkdtempSync(join(tmpdir(), 'patch-update-window-'));
  for (const name of WINDOW_FILES) {
    writeFileSync(join(files, name), readFileSync(join(__dirname, name)));
  }
  const helper = spawn(
    '/bin/sh',
    [
      '-c',
      UPDATING_SCRIPT,
      'sh',
      w.label,
      w.bundlePath,
      String(w.waitSeconds),
      OPEN_WHILE_INSTALLING_ARG,
      String(w.appPid),
      w.expectedVersion,
      w.state,
      files,
    ],
    { detached: true, stdio: 'ignore' },
  );
  helper.unref();
  if (helper.pid === undefined) throw new Error('the update window could not be started');
  return helper.pid;
}

/** Take the window down again (the restart did not go ahead). Its whole process group goes. */
export function cancelUpdateWindow(pid: number): void {
  process.kill(-pid, 'SIGTERM');
}
