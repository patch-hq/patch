// What an install from before the host rename left behind, and how a new install clears it.
// Everything here runs only when the old thing is detected, and none of it is on the
// normal update path. Delete this file once no supported host can still carry the
// pre-rename names (raise MIN_SUPPORTED_HOST_VERSION in the server past the release that
// registered the new ones).

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  detail,
  must,
  probe,
  ServiceRegistrationError,
  SYSTEMD_UNIT,
  type ServiceTarget,
} from '../installer/service/ops.js';

/** The launchd labels a host installed before the rename carries. */
export const LEGACY_SERVICE_LABELS = [
  'me.tomchambers.patch-daemon',
  'me.tomchambers.patch-host',
] as const;
export const LEGACY_SYSTEMD_UNIT = 'patch-daemon.service';

export function legacySystemdUnitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', LEGACY_SYSTEMD_UNIT);
}

export function legacyLaunchdPlistPath(home: string, label: string): string {
  return join(home, 'Library', 'LaunchAgents', `${label}.plist`);
}

/**
 * Two jobs would fight over the host's port, so a pre-rename job goes before the new one
 * is registered. This kills the running host; the installer outlives it in its own
 * process group. `system` also clears the pre-rename system jobs.
 */
export async function removeLegacyLaunchdJobs(
  target: ServiceTarget,
  system: boolean,
): Promise<string[]> {
  const notes: string[] = [];
  for (const label of LEGACY_SERVICE_LABELS) {
    const plist = legacyLaunchdPlistPath(target.home, label);
    await probe('launchctl', ['bootout', `gui/${target.uid}/${label}`]);
    if (existsSync(plist)) {
      rmSync(plist, { force: true });
      notes.push(`removed the pre-rename LaunchAgent at ${plist}`);
    }
    if (system) {
      const systemPlist = `/Library/LaunchDaemons/${label}.plist`;
      await probe('sudo', ['-n', 'launchctl', 'bootout', `system/${label}`]);
      if (existsSync(systemPlist)) {
        await must('sudo', ['-n', 'rm', systemPlist]);
        notes.push(`removed the pre-rename system job at ${systemPlist}`);
      }
    }
  }
  return notes;
}

export const hasLegacySystemdUnit = (home: string): boolean =>
  existsSync(legacySystemdUnitPath(home));

/**
 * The running host is the old unit, and so is this installer when it was started by a
 * self-update: stopping the old unit kills both. A transient unit outlives that and
 * finishes the swap — old unit off and gone, new unit up (the two cannot overlap, they
 * share the host's port).
 */
export async function swapLegacySystemdUnit(home: string): Promise<void> {
  const swap = [
    `systemctl --user disable --now ${LEGACY_SYSTEMD_UNIT}`,
    `rm -f '${legacySystemdUnitPath(home)}'`,
    'systemctl --user daemon-reload',
    `systemctl --user restart ${SYSTEMD_UNIT}`,
  ].join(' && ');
  try {
    await must('systemd-run', ['--user', '--collect', '--quiet', '--wait', 'sh', '-c', swap]);
  } catch (err) {
    throw new ServiceRegistrationError('systemd-run (swap patch-daemon → patch-host)', detail(err));
  }
}

/**
 * Runtimes an older install left: the pre-bundle bare binary would keep a second,
 * prompting runtime on disk, and `~/.patch/node` is older still. Removed only once the new
 * host is confirmed up: a running host may have been launched from one, and its turn
 * runners spawn that path.
 */
export function removeLegacyRuntimes(patchHome: string, platform: NodeJS.Platform): void {
  if (platform === 'darwin') rmSync(join(patchHome, 'runtime', 'patch-host'), { force: true });
  rmSync(join(patchHome, 'node'), { force: true });
}
