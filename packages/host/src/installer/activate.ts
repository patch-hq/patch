// Making a staged build the one the host runs, in a strict order that keeps the old build
// recoverable until the new one says it is ready:
//
//   prepare   self-check the staged build, install its runtime, make the service definition
//             right, write the attempt, flip `current`   (a failure before the flip leaves `current` untouched)
//   commit    restart the host and report
//
// The installer does not judge the new host: that is the new build's own start (update/countStart.ts),
// which puts the old version back if it never becomes ready, and the new host's `ready`, which
// settles the attempt. The one put-back here is when the service manager refuses the restart, so
// that no new host ever ran.

import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { currentVersion, flipCurrent, versionDir } from '../update/current.js';
import { putBack } from '../update/putBack.js';
import { updateRecord } from '../update/record.js';
import { installRuntime, selfCheck, type BuildInfo } from './artifact.js';
import { EXIT, InstallerError } from './exitCodes.js';
import { wsAddressOf } from '../serverAddress.js';
import { SECRET_ENV, type MachineSettings } from './machineSettings.js';
import { installerLog } from './runLog.js';
import {
  hostLogSize,
  hostLogTail,
  hostProgramPath,
  servicePath,
  SERVICE_LABEL,
  SYSTEMD_UNIT,
  type ServiceDefinition,
  type ServiceOps,
  type ServiceRunState,
} from './service/index.js';
import type { InstallerContext } from './types.js';

export interface Activation {
  build: BuildInfo;
  installDir: string;
  stableNode: string;
  def: ServiceDefinition;
  ops: ServiceOps;
  /** The version `current` named before the flip. Undefined on a first install. */
  previous: string | undefined;
  /** The attempt written for this install: absent on a first install and on a reinstall of the same version. */
  attemptId: string | undefined;
}

/** The unit definition for a host with these settings. Nothing in it names a version. */
export function buildDefinition(
  ctx: InstallerContext,
  patchHome: string,
  stableNode: string,
  settings: Required<Pick<MachineSettings, 'serverUrl' | 'hostName'>> &
    Pick<MachineSettings, 'env' | 'relay'>,
): ServiceDefinition {
  const home = ctx.env['HOME'] as string;
  const machineEnv = settings.env ?? {};
  const secret = (k: string): boolean => (SECRET_ENV as readonly string[]).includes(k);
  const { relay } = settings;
  return {
    nodePath: stableNode,
    programPath: hostProgramPath(patchHome),
    home,
    uid: ctx.uid,
    env: {
      HOME: home,
      USER: userInfo().username,
      PATH: servicePath(home),
      PATCH_SERVER_URL: settings.serverUrl,
      PATCH_SERVER_WS_URL: wsAddressOf(settings.serverUrl),
      PATCH_HOST_NAME: settings.hostName,
      ...(relay
        ? {
            PATCH_RELAY_URL: relay.url,
            PATCH_RELAY_CHANNEL: relay.channel,
            PATCH_RELAY_SERVER_KEY: relay.serverKey,
            PATCH_RELAY_BRIDGE_PORT: String(relay.port),
          }
        : {}),
      // Trust the OS certificate store and honour the proxy environment, so a network that
      // re-signs TLS does not leave the host unable to connect.
      NODE_USE_SYSTEM_CA: '1',
      NODE_USE_ENV_PROXY: '1',
      // The one agent backend patch drives. Its own install is provisioned on the host (spec/11).
      SDK_BACKEND: 'real',
      // End-of-utterance detection and barge-in use the voice component, fetched on first use.
      VAD_BACKEND: 'silero',
      // spec/11 § Env: credentials travel with the install command and are carried into the unit.
      ...Object.fromEntries(Object.entries(machineEnv).filter(([k]) => !secret(k))),
    },
    secretEnv: {
      ...Object.fromEntries(Object.entries(machineEnv).filter(([k]) => secret(k))),
    },
  };
}

/**
 * Whether the job is up, once it has had a moment to fall over. Only a person at a terminal
 * is told this, and only on an install with no earlier version to judge it or put it back. A crash-looping host is
 * "running" for the instant between exec and abort, so sampling once right after start
 * reports success for a service that is already dying. Poll until it is up and STAYS up, or
 * until the window closes.
 */
export async function settledRunState(
  ops: ServiceOps,
  target: { home: string; uid: number },
  attempts = 6,
  delayMs = 500,
  startupAttempts = 160,
): Promise<ServiceRunState> {
  const sleep = () => new Promise((r) => setTimeout(r, delayMs));
  let last: ServiceRunState = { running: false, detail: 'service never reported a state' };
  // A freshly started job is not instantly up: launchd reports `spawn` while the process
  // execs, and on a hosted CI runner the first exec of a new binary can stall for >20s.
  for (let i = 0; i < startupAttempts; i++) {
    await sleep();
    last = await ops.runState(target);
    if (last.running) break;
  }
  if (!last.running) return last;
  for (let i = 0; i < attempts; i++) {
    await sleep();
    last = await ops.runState(target);
    if (!last.running) return last;
  }
  return last;
}

/** A build that did not take is not kept: nothing runs it, and nothing prunes it before the next update. */
function discardBuild(patchHome: string, version: string): void {
  if (currentVersion(patchHome) !== version) {
    rmSync(versionDir(patchHome, version), { recursive: true, force: true });
  }
}

/** Everything up to, and including, flipping `current`. */
export async function prepare(
  ctx: InstallerContext,
  input: {
    patchHome: string;
    build: BuildInfo;
    installDir: string;
    settings: Parameters<typeof buildDefinition>[3];
    ops: ServiceOps;
  },
): Promise<Activation> {
  const { patchHome, build, installDir, ops } = input;
  let stableNode: string;
  let def: ServiceDefinition;
  try {
    await (ctx.selfCheck ?? ((dir) => selfCheck(dir, ctx.platform, ctx.env)))(installDir);
    stableNode = installRuntime(patchHome, installDir, ctx.platform);
    def = buildDefinition(ctx, patchHome, stableNode, input.settings);
    const registered = await ops.register(def);
    for (const note of registered.notes) ctx.io.out(`  ${note}`);
  } catch (err) {
    discardBuild(patchHome, build.version);
    throw err;
  }
  const previous = currentVersion(patchHome);
  const attemptId =
    previous !== undefined && previous !== build.version
      ? await beginAttempt(ctx, patchHome, previous, build.version)
      : undefined;
  flipCurrent(patchHome, build.version);
  ctx.io.out(
    `  installed ${build.version} (${build.gitSha}, built ${build.builtAt}) → ${installDir}`,
  );
  return { build, installDir, stableNode, def, ops, previous, attemptId };
}

/** The attempt the new build is judged by, written before anything points at it. The host that started this installer already wrote the rest of it. */
async function beginAttempt(
  ctx: InstallerContext,
  patchHome: string,
  from: string,
  to: string,
): Promise<string> {
  const hostsId = ctx.env['PATCH_UPDATE_ATTEMPT'];
  const rec = await updateRecord(patchHome, installerLog, (r) => {
    const own = r.attempt?.id === hostsId ? r.attempt : undefined;
    return {
      ...r,
      attempt: {
        id: own?.id ?? randomUUID(),
        startedAt: Date.now(),
        ...own,
        from,
        to,
        phase: 'restart',
        starts: 0,
      },
    };
  });
  return (rec.attempt as { id: string }).id;
}

const RESTART_HELP = `launchctl kickstart -k gui/$(id -u)/${SERVICE_LABEL}  (macOS) or  systemctl --user restart ${SYSTEMD_UNIT}  (Linux)`;

/** The service manager refused to restart the host, so no new host ran: put the old one back and start it. */
async function refused(
  ctx: InstallerContext,
  act: Activation,
  patchHome: string,
  message: string,
): Promise<never> {
  const { attemptId, previous } = act;
  if (attemptId !== undefined) {
    try {
      await updateRecord(patchHome, installerLog, (rec) =>
        rec.attempt?.id === attemptId
          ? putBack(patchHome, rec, { code: 'service', message }, Date.now())
          : rec,
      );
      await act.ops.start(act.def);
      ctx.io.err(`  put ${previous} back as the running version`);
    } catch (err) {
      ctx.io.err(`  ALSO could not put the previous version back: ${(err as Error).message}`);
    }
  }
  discardBuild(patchHome, act.build.version);
  throw new InstallerError(EXIT.service, message);
}

/**
 * Restart the host onto the new build. `report` makes a person at a terminal wait to be told
 * whether it stayed up; an update does not wait, since the new build judges itself.
 */
export async function commit(
  ctx: InstallerContext,
  act: Activation,
  patchHome: string,
  report: boolean,
): Promise<{ pid: number | undefined; logMark: number }> {
  const { ops, def } = act;
  const logMark = hostLogSize(def.home);
  try {
    await ops.start(def);
  } catch (err) {
    return refused(ctx, act, patchHome, (err as Error).message);
  }
  if (!report) return { pid: undefined, logMark };
  // Do NOT trust the start command's exit status. `systemctl restart` and `launchctl kickstart`
  // both return 0 for a unit that comes up and dies immediately.
  const state = await settledRunState(ops, def, undefined, ctx.runStatePollMs);
  if (!state.running) {
    const tail = hostLogTail(def.home, 20, logMark);
    const said =
      tail.trim().length > 0 ? `\n  The host said:\n    ${tail.split('\n').join('\n    ')}` : '';
    throw new InstallerError(
      EXIT.notRunning,
      `the service was started but is not running. ${state.detail}${said}\n` +
        `  Fix the cause, then restart it: ${RESTART_HELP}`,
    );
  }
  ctx.io.out(`  service started (pid ${state.pid ?? 'unknown'})`);
  return { pid: state.pid, logMark };
}
