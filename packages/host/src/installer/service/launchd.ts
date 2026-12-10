// launchd has two ways to own a per-user background process, and which one this
// host can have is not a preference — it is what the host allows.
//
//   * A system host in `/Library/LaunchDaemons`, running as this user via
//     `UserName`. It starts at boot before anyone logs in and keeps running
//     through logout, which is what spec/02's "runs through logout, ... and any
//     app on the same host closing" asks for. Installing it needs root, so
//     it is available exactly when this user already has passwordless sudo on
//     their own host.
//   * A LaunchAgent in `~/Library/LaunchAgents`, bootstrapped into `gui/<uid>`.
//     No privileges needed, starts at login, restarts on failure — and ends
//     with the login session. (`user/<uid>` is not an alternative: modern macOS
//     refuses to bootstrap into it at all, root or not.)
//
// When only the second is available the installer SAYS so, and prints the one
// command that changes it. The difference is stated out loud, never papered over.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { removeLegacyLaunchdJobs } from '../../migrations/legacy.js';
import { installerLog } from '../runLog.js';
import { launchdPlist, launchdPlistPath } from './definition.js';
import {
  detail,
  must,
  probe,
  SERVICE_LABEL,
  ServiceRegistrationError,
  type ServiceDefinition,
  type ServiceOps,
  type ServiceRunState,
  type ServiceTarget,
} from './ops.js';

const SYSTEM_PLIST_PATH = `/Library/LaunchDaemons/${SERVICE_LABEL}.plist`;

interface LaunchdMode {
  /** `system` or `gui/<uid>`. */
  domain: string;
  target: string;
  plistPath: string;
  /** A launchctl step that has to work. */
  ctl: (args: string[]) => Promise<{ stdout: string; stderr: string }>;
  /** A launchctl question: is the job loaded? */
  ask: (args: string[]) => ReturnType<typeof probe>;
  survivesLogout: boolean;
}

async function launchdMode(t: ServiceTarget): Promise<LaunchdMode> {
  if ((await probe('sudo', ['-n', 'true'])).ok) {
    return {
      domain: 'system',
      target: `system/${SERVICE_LABEL}`,
      plistPath: SYSTEM_PLIST_PATH,
      ctl: (args) => must('sudo', ['-n', 'launchctl', ...args]),
      ask: (args) => probe('sudo', ['-n', 'launchctl', ...args]),
      survivesLogout: true,
    };
  }
  return {
    domain: `gui/${t.uid}`,
    target: `gui/${t.uid}/${SERVICE_LABEL}`,
    plistPath: launchdPlistPath(t.home),
    ctl: (args) => must('launchctl', args),
    ask: (args) => probe('launchctl', args),
    survivesLogout: false,
  };
}

/**
 * Is the job already loaded from exactly the plist we would write now, with no
 * copy in the other domain? Then nothing about its registration needs to change.
 */
async function launchdJobUnchanged(
  def: ServiceDefinition,
  mode: LaunchdMode,
  agentPath: string,
): Promise<boolean> {
  const system = mode.domain === 'system';
  if (system ? existsSync(agentPath) : existsSync(SYSTEM_PLIST_PATH)) return false;
  let current: string;
  if (system) {
    const cat = await probe('sudo', ['-n', 'cat', SYSTEM_PLIST_PATH]);
    if (!cat.ok) return false;
    current = cat.stdout;
  } else {
    if (!existsSync(agentPath)) return false;
    current = readFileSync(agentPath, 'utf8');
  }
  if (current !== launchdPlist(def, system)) return false;
  return (await mode.ask(['print', mode.target])).ok;
}

/**
 * Set when `register` booted the job out and back in during this process. That
 * job has just been started by launchd (RunAtLoad), so `start` must not
 * SIGTERM it: killing a host that is still coming up leaves it in launchd's
 * restart throttle (state=spawn) and the install reports it as not running.
 */
let launchdJobJustBootstrapped = false;

async function stageSystemPlist(
  def: ServiceDefinition,
  agentPath: string,
  notes: string[],
): Promise<void> {
  // ONE label, ONE job. macOS auto-bootstraps anything in ~/Library/LaunchAgents at
  // login, so a plist left there beside a system job gives the host two hosts under one
  // label after a reboot — the second crash-looping forever on the first's port.
  await probe('launchctl', ['bootout', `gui/${def.uid}/${SERVICE_LABEL}`]);
  if (existsSync(agentPath)) {
    rmSync(agentPath, { force: true });
    notes.push(
      `removed the LaunchAgent copy at ${agentPath} — this host runs the system job, ` +
        'and two jobs under one label would fight over the host’s port at every login',
    );
  }
  // The plist carries this host's credentials, so it is written 0600 and installed as
  // root-owned 0600 — never a world-readable copy under HOME.
  const staged = join(def.home, '.patch', `${SERVICE_LABEL}.plist`);
  writeFileSync(staged, launchdPlist(def, true), { encoding: 'utf8', mode: 0o600 });
  chmodSync(staged, 0o600);
  try {
    await must('sudo', ['-n', 'cp', staged, SYSTEM_PLIST_PATH]);
    await must('sudo', ['-n', 'chown', 'root:wheel', SYSTEM_PLIST_PATH]);
    await must('sudo', ['-n', 'chmod', '600', SYSTEM_PLIST_PATH]);
  } catch (err) {
    throw new ServiceRegistrationError(`installing ${SYSTEM_PLIST_PATH}`, detail(err));
  } finally {
    rmSync(staged, { force: true });
  }
}

function writeAgentPlist(def: ServiceDefinition, agentPath: string, notes: string[]): void {
  // A LaunchAgent install must not leave a system job behind either. We are here because
  // this user cannot elevate, so a system plist that IS there cannot be removed from here
  // — it is reported loudly with the one command that removes it.
  mkdirSync(dirname(agentPath), { recursive: true });
  writeFileSync(agentPath, launchdPlist(def, false), { encoding: 'utf8', mode: 0o600 });
  chmodSync(agentPath, 0o600);
  installerLog(`ok: wrote plist ${agentPath}`);
  if (existsSync(SYSTEM_PLIST_PATH)) {
    notes.push(
      `WARNING: a system job is also installed at ${SYSTEM_PLIST_PATH}. Two jobs under one ` +
        'label will fight over the host’s port. Remove it with: ' +
        `sudo launchctl bootout system/${SERVICE_LABEL}; sudo rm ${SYSTEM_PLIST_PATH}`,
    );
  }
}

export const launchdOps: ServiceOps = {
  async register(def) {
    launchdJobJustBootstrapped = false;
    mkdirSync(join(def.home, '.patch', 'logs'), { recursive: true });
    const mode = await launchdMode(def);
    const agentPath = launchdPlistPath(def.home);
    const notes = await removeLegacyLaunchdJobs(def, mode.domain === 'system');
    // Re-registering boots the whole job out, and a chat's turn runner belongs to that job
    // as far as launchd is concerned. So when the job is already loaded from a plist
    // identical to the one we would write, it is left exactly as it is and `start`
    // restarts only the host process.
    if (await launchdJobUnchanged(def, mode, agentPath)) {
      notes.push(
        `launchd job ${SERVICE_LABEL} already registered with this definition — left loaded so running chats keep going`,
      );
      return { unitPath: mode.plistPath, notes };
    }
    if (mode.domain === 'system') await stageSystemPlist(def, agentPath, notes);
    else writeAgentPlist(def, agentPath, notes);
    // Booting out a job that isn't loaded is the idempotent half of "register".
    await mode.ask(['bootout', mode.target]);
    // launchd tears a job down asynchronously, and bootstrapping while the old one is
    // still going away fails with a bare "Bootstrap failed: 5: Input/output error".
    for (let i = 0; i < 50; i += 1) {
      if (!(await mode.ask(['print', mode.target])).ok) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      await mode.ctl(['bootstrap', mode.domain, mode.plistPath]);
    } catch (err) {
      throw new ServiceRegistrationError(`launchctl bootstrap ${mode.domain}`, detail(err));
    }
    launchdJobJustBootstrapped = true;
    try {
      await mode.ctl(['enable', mode.target]);
    } catch (err) {
      throw new ServiceRegistrationError(`launchctl enable ${mode.target}`, detail(err));
    }
    notes.push(
      `launchd job ${SERVICE_LABEL} registered in domain ${mode.domain} (${mode.plistPath})`,
      'start-at-boot: RunAtLoad; always-restart: KeepAlive=true',
      mode.survivesLogout
        ? 'a system job running as this user: it starts at boot and runs through logout'
        : `NOTE: ${mode.domain} ends with your login session, so the host stops at logout and ` +
            'starts again at login. To make it run through logout, run: ' +
            `sudo cp ${agentPath} ${SYSTEM_PLIST_PATH} && sudo launchctl bootstrap system ${SYSTEM_PLIST_PATH}`,
    );
    return { unitPath: mode.plistPath, notes };
  },

  async start(target) {
    const mode = await launchdMode(target);
    // `kickstart -k` kills the job's processes, which takes every running chat's turn
    // runner with it. Ask the host process alone to exit instead; KeepAlive brings it
    // back, and AbandonProcessGroup leaves its children. A job register just
    // bootstrapped has no chats to preserve: restart it with -k rather than signalling a
    // host that is still starting.
    const justBootstrapped = launchdJobJustBootstrapped;
    launchdJobJustBootstrapped = false;
    const state = justBootstrapped ? undefined : await launchdOps.runState(target);
    if (state?.running && state.pid !== undefined) {
      try {
        process.kill(state.pid, 'SIGTERM');
      } catch (err) {
        throw new ServiceRegistrationError(`signalling host pid ${state.pid}`, detail(err));
      }
      // launchd throttles a respawn after an exit (10s by default), which is longer than
      // the installer waits before judging the service dead. Wait for the replacement; if
      // it is being held back, a plain `kickstart` (no -k, so nothing is killed) starts it.
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const next = await launchdOps.runState(target);
        if (next.running && next.pid !== undefined && next.pid !== state.pid) return;
      }
      try {
        await mode.ctl(['kickstart', mode.target]);
      } catch (err) {
        throw new ServiceRegistrationError('launchctl kickstart', detail(err));
      }
      return;
    }
    try {
      // Nothing is running, so there are no chats to preserve: -k also restarts a job
      // stuck in its spawn state after the first bootstrap, which a plain kickstart leaves alone.
      await mode.ctl(['kickstart', '-k', mode.target]);
    } catch (err) {
      throw new ServiceRegistrationError('launchctl kickstart', detail(err));
    }
  },

  async status(target) {
    const mode = await launchdMode(target);
    return (await mode.ctl(['print', mode.target])).stdout;
  },

  async runState(target): Promise<ServiceRunState> {
    const mode = await launchdMode(target);
    const printed = await mode.ask(['print', mode.target]);
    if (!printed.ok) {
      return { running: false, detail: `launchctl print ${mode.target}: ${detail(printed.error)}` };
    }
    const { stdout } = printed;
    const pid = /^\s*pid\s*=\s*(\d+)/m.exec(stdout)?.[1];
    const state = /^\s*state\s*=\s*(\S+)/m.exec(stdout)?.[1];
    // `last exit code` is launchd's record of the previous run: on a crash-looping job it
    // is the host's own exit status, which says "this came up and died".
    const lastExit = /^\s*last exit code\s*=\s*(\S+)/m.exec(stdout)?.[1];
    return {
      running: state === 'running' && pid !== undefined,
      ...(pid !== undefined ? { pid: Number(pid) } : {}),
      detail: `launchd state=${state ?? 'unknown'}${
        lastExit !== undefined ? `, last exit code=${lastExit}` : ''
      }`,
    };
  },
};
