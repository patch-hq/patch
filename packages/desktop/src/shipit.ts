// Squirrel.Mac installs an update in a helper of its own, ShipIt, that outlives
// the app. It aborts ("App Still Running Error") if any copy of the app is
// running when it swaps the bundle, and it relaunches the app itself when done.
// So a copy opened while it works must not stay up and must not start its own
// update: it hands over to a small script that says what is happening and exits.

import { spawn, spawnSync } from 'node:child_process';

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
 * Whether the installer is really mid-install. Its job lingers a moment after it
 * has relaunched the app, so a copy ShipIt itself started looks twice: that one
 * sees the job end, a copy opened during an install sees it carry on.
 */
export function installerBusy(
  label: string,
  run?: (cmd: string, args: string[]) => string | null,
  pause: (ms: number) => void = sleepSync,
): boolean {
  if (!installerRunning(label, run)) return false;
  pause(SETTLE_MS);
  return installerRunning(label, run);
}

const SETTLE_MS = 700;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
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
// The window is a bare AppKit panel run by osascript (JavaScript): a spinner and a
// line of text, no buttons and no close box. A plain `display dialog` cannot stay up
// without a button, and cannot be closed from outside; killing this process closes
// the window. Dialogs (the long wait, a failed install) are `display dialog`.
const WINDOW_JS = `
ObjC.import('Cocoa');
function run(argv) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, 380, 96), $.NSWindowStyleMaskTitled, $.NSBackingStoreBuffered, false);
  win.title = 'Patch';
  const spinner = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(24, 32, 32, 32));
  spinner.style = $.NSProgressIndicatorStyleSpinning;
  spinner.indeterminate = true;
  spinner.startAnimation(null);
  const text = $.NSTextField.labelWithString(argv[0]);
  text.frame = $.NSMakeRect(70, 28, 290, 40);
  win.contentView.addSubview(spinner);
  win.contentView.addSubview(text);
  win.level = $.NSFloatingWindowLevel;
  win.center;
  win.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  app.run;
}
`;

// Waits while the old app is still quitting ($5, 0 for none) or ShipIt holds its PID,
// then checks the bundle really is the version expected ($6, empty to skip), opens
// Patch (ShipIt relaunches it after a Restart but not after an install triggered by a
// quit, so opening is harmless either way) and waits for it before closing the window.
// Only one runs at a time: a second one (a copy opened mid-restart) leaves the first to it.
// Arguments, not interpolation: $1 label, $2 app, $3 seconds before the long-wait
// question, $4 the flag for opening anyway, $5 old pid, $6 expected version, $7 window text.
const UPDATING_SCRIPT = `
label=$1 app=$2 wait=$3 flag=$4 oldpid=$5 version=$6 message=$7
lock="$HOME/Library/Caches/$label.updating"
if [ -f "$lock" ] && kill -0 "$(cat "$lock")" 2>/dev/null; then exit 0; fi
echo $$ > "$lock"
win=
show() { osascript -l JavaScript -e "$PATCH_UPDATE_WINDOW_JS" "$message" >/dev/null 2>&1 & win=$!; }
hide() { if [ -n "$win" ]; then kill "$win" 2>/dev/null; wait "$win" 2>/dev/null; fi; win=; }
trap 'hide; rm -f "$lock"' EXIT
busy() { { [ "$oldpid" -gt 0 ] && kill -0 "$oldpid" 2>/dev/null; } || launchctl list "$label" 2>/dev/null | grep -q '"PID"'; }
show
waited=0
while busy; do
  waited=$((waited + 1))
  if [ "$waited" -ge "$wait" ]; then
    hide
    answer=$(osascript -e 'button returned of (display dialog "The update is still installing. Opening Patch now can stop it from finishing." with title "Patch" buttons {"Keep waiting", "Open Patch anyway"} default button 1)' 2>/dev/null)
    if [ "$answer" = "Open Patch anyway" ]; then rm -f "$lock"; exec open "$app" --args "$flag"; fi
    waited=0
    show
  fi
  sleep 1
done
sleep 1
if [ -n "$version" ] && [ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist" 2>/dev/null)" != "$version" ]; then
  hide
  osascript -e 'display dialog "Patch could not finish updating." with title "Patch" buttons {"Open Patch"} default button 1' >/dev/null 2>&1
  rm -f "$lock"
  exec open "$app"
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
  message: string;
}

/** Start the window and its waiting script, detached so they survive this copy quitting. */
export function showUpdateWindow(w: UpdateWindow): number {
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
      w.message,
    ],
    {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, PATCH_UPDATE_WINDOW_JS: WINDOW_JS },
    },
  );
  helper.unref();
  if (helper.pid === undefined) throw new Error('the update window could not be started');
  return helper.pid;
}

/** Take the window down again (the restart did not go ahead). Its whole process group goes. */
export function cancelUpdateWindow(pid: number): void {
  process.kill(-pid, 'SIGTERM');
}
