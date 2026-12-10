// The systemd user unit: registered under the invoking user, started at boot through
// lingering, restarted on failure.

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hasLegacySystemdUnit, swapLegacySystemdUnit } from '../../migrations/legacy.js';
import {
  systemdSecretsFile,
  systemdSecretsPath,
  systemdUnit,
  systemdUnitPath,
} from './definition.js';
import {
  detail,
  must,
  probe,
  ServiceRegistrationError,
  SYSTEMD_UNIT,
  type ServiceDefinition,
  type ServiceOps,
  type ServiceRunState,
} from './ops.js';

/**
 * Lingering is what makes a systemd user unit survive logout and come up at
 * boot without anyone logging in (spec/02: "It runs through logout"). Without
 * it the unit dies with the last session, so a host that cannot enable it
 * is told exactly which root command to run rather than being left with a
 * host that quietly disappears.
 */
async function ensureLinger(def: ServiceDefinition): Promise<string> {
  const user = def.env['USER'] ?? process.env['USER'] ?? String(def.uid);
  const shown = await probe('loginctl', ['show-user', user, '--property=Linger', '--value']);
  if (shown.ok && shown.stdout.trim() === 'yes') {
    return `lingering already enabled for ${user} (survives logout)`;
  }
  try {
    await must('loginctl', ['enable-linger', user]);
    return `lingering enabled for ${user} (survives logout, starts at boot)`;
  } catch (err) {
    throw new ServiceRegistrationError(
      `loginctl enable-linger ${user}`,
      `${detail(err)}\nRun \`sudo loginctl enable-linger ${user}\` and re-run the installer. ` +
        'Without lingering the host stops at logout instead of running through it.',
    );
  }
}

export const systemdOps: ServiceOps = {
  async register(def) {
    const unitPath = systemdUnitPath(def.home);
    mkdirSync(dirname(unitPath), { recursive: true });
    mkdirSync(join(def.home, '.patch', 'logs'), { recursive: true });
    // The unit carries this host's credentials, so it is owner-only. systemd --user reads
    // it as this same user.
    writeFileSync(unitPath, systemdUnit(def), { encoding: 'utf8', mode: 0o600 });
    chmodSync(unitPath, 0o600);
    if (def.secretEnv !== undefined && Object.keys(def.secretEnv).length > 0) {
      const secretsPath = systemdSecretsPath(def.home);
      writeFileSync(secretsPath, systemdSecretsFile(def.secretEnv), {
        encoding: 'utf8',
        mode: 0o600,
      });
      chmodSync(secretsPath, 0o600);
    }
    try {
      await must('systemctl', ['--user', 'daemon-reload']);
    } catch (err) {
      throw new ServiceRegistrationError('systemctl --user daemon-reload', detail(err));
    }
    try {
      await must('systemctl', ['--user', 'enable', SYSTEMD_UNIT]);
    } catch (err) {
      throw new ServiceRegistrationError(`systemctl --user enable ${SYSTEMD_UNIT}`, detail(err));
    }
    return {
      unitPath,
      notes: [
        `systemd user unit ${SYSTEMD_UNIT} registered at ${unitPath}`,
        'start-at-boot: WantedBy=default.target; always-restart: Restart=always',
        await ensureLinger(def),
      ],
    };
  },

  async start(target) {
    if (hasLegacySystemdUnit(target.home)) return swapLegacySystemdUnit(target.home);
    try {
      await must('systemctl', ['--user', 'restart', SYSTEMD_UNIT]);
    } catch (err) {
      throw new ServiceRegistrationError(`systemctl --user restart ${SYSTEMD_UNIT}`, detail(err));
    }
  },

  async status() {
    // `status` exits non-zero for an inactive unit, which is information, not a failure.
    const shown = await probe('systemctl', ['--user', 'status', SYSTEMD_UNIT]);
    return shown.ok ? shown.stdout : shown.stdout || detail(shown.error);
  },

  async runState(): Promise<ServiceRunState> {
    // One call, machine-readable: ActiveState/SubState say whether it is up, MainPID
    // identifies the instance (a changed pid between two probes is a restart), NRestarts
    // and Result are how a crash loop announces itself.
    const props = ['ActiveState', 'SubState', 'MainPID', 'NRestarts', 'Result', 'ExecMainStatus'];
    const shown = await probe('systemctl', [
      '--user',
      'show',
      SYSTEMD_UNIT,
      ...props.map((p) => `-p${p}`),
    ]);
    if (!shown.ok) {
      return { running: false, detail: `systemctl --user show: ${detail(shown.error)}` };
    }
    const read = (key: string): string | undefined =>
      new RegExp(`^${key}=(.*)$`, 'm').exec(shown.stdout)?.[1];
    const pid = Number(read('MainPID') ?? '0');
    return {
      running: read('ActiveState') === 'active' && pid > 0,
      ...(pid > 0 ? { pid } : {}),
      detail:
        `systemd ActiveState=${read('ActiveState') ?? 'unknown'} ` +
        `SubState=${read('SubState') ?? 'unknown'} Result=${read('Result') ?? 'unknown'} ` +
        `NRestarts=${read('NRestarts') ?? '0'} ExecMainStatus=${read('ExecMainStatus') ?? 'unknown'}`,
    };
  },
};
