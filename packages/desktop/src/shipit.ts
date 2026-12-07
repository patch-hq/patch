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

// Done, ShipIt relaunches the app itself after an update the person asked for, but not
// after one applied on quit, so the script opens it either way; opening a running app
// only brings it forward.
// Arguments, not interpolation: $1 label, $2 app, $3 seconds to wait, $4 the flag for opening anyway.
const HANDOVER_SCRIPT = `
osascript -e 'display dialog "Patch is finishing an update. It will open by itself in a moment." with title "Patch" buttons {"OK"} default button 1 giving up after 15' >/dev/null 2>&1 &
waited=0
while launchctl list "$1" 2>/dev/null | grep -q '"PID"'; do
  waited=$((waited + 1))
  if [ "$waited" -ge "$3" ]; then
    answer=$(osascript -e 'button returned of (display dialog "The update is still installing. Opening Patch now can stop it from finishing." with title "Patch" buttons {"Keep waiting", "Open Patch anyway"} default button 1)' 2>/dev/null)
    if [ "$answer" = "Open Patch anyway" ]; then exec open "$2" --args "$4"; fi
    waited=0
  fi
  sleep 1
done
sleep 2
exec open "$2"
`;

/** Start the helper detached, so it survives this copy quitting. */
export function handOverToInstaller(label: string, bundlePath: string, waitSeconds: number): void {
  spawn(
    '/bin/sh',
    [
      '-c',
      HANDOVER_SCRIPT,
      'sh',
      label,
      bundlePath,
      String(waitSeconds),
      OPEN_WHILE_INSTALLING_ARG,
    ],
    {
      detached: true,
      stdio: 'ignore',
    },
  ).unref();
}
