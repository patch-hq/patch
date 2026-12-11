// Making a staged build the one the host runs, in a strict order that keeps the old build
// recoverable until the very last step:
//
//   prepare   self-check the staged build, install its runtime, make the service definition
//             right, flip `current`           (a failure here leaves `current` untouched)
//   commit    restart the host and wait for it to stay up (the commit point)
//
// The unit runs `~/.patch/current/host.mjs`, so a normal update does not change it and an
// unchanged launchd job stays loaded. If the restart fails, or the new host will not stay up,
// `current` is put back and the old host restarted: an installer that exits non-zero has
// always left `current` where it found it.

import { rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { afterFailure } from '../update/policy.js';
import { currentVersion, flipCurrent, versionDir } from '../update/current.js';
import { updateRecord } from '../update/record.js';
import { installRuntime, selfCheck, type BuildInfo } from './artifact.js';
import { EXIT, InstallerError } from './exitCodes.js';
import { SECRET_ENV, wsUrlFor, type MachineSettings } from './machineSettings.js';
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
}

/** The unit definition for a host with these settings. Nothing in it names a version. */
export function buildDefinition(
  ctx: InstallerContext,
  patchHome: string,
  stableNode: string,
  settings: Required<Pick<MachineSettings, 'serverUrl' | 'internalToken' | 'hostName'>> &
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
      PATCH_SERVER_WS_URL: wsUrlFor(settings.serverUrl),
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
      PATCH_INTERNAL_TOKEN: settings.internalToken,
      ...Object.fromEntries(Object.entries(machineEnv).filter(([k]) => secret(k))),
    },
  };
}

/**
 * Whether the job is up, once it has had a moment to fall over. A crash-looping host is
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
  flipCurrent(patchHome, build.version);
  ctx.io.out(
    `  installed ${build.version} (${build.gitSha}, built ${build.builtAt}) → ${installDir}`,
  );
  return { build, installDir, stableNode, def, ops, previous };
}

const RESTART_HELP = `launchctl kickstart -k gui/$(id -u)/${SERVICE_LABEL}  (macOS) or  systemctl --user restart ${SYSTEMD_UNIT}  (Linux)`;

/** Put the previous version back and restart onto it. */
async function revert(ctx: InstallerContext, act: Activation, patchHome: string): Promise<void> {
  if (act.previous === undefined) return;
  flipCurrent(patchHome, act.previous);
  await act.ops.start(act.def);
  ctx.io.err(`  put ${act.previous} back as the running version`);
}

/**
 * Restart the host onto the new build and wait for it to stay up. If it cannot be restarted or
 * will not stay up, the previous version is put back before this fails, so a failure here still
 * leaves `current` as it was. Throws `InstallerError`.
 */
export async function commit(
  ctx: InstallerContext,
  act: Activation,
  patchHome: string,
): Promise<{ pid: number | undefined; logMark: number }> {
  const { ops, def } = act;
  const attemptId = ctx.env['PATCH_UPDATE_ATTEMPT'];
  if (attemptId) {
    await updateRecord(patchHome, installerLog, (rec) =>
      rec.attempt?.id === attemptId
        ? { ...rec, attempt: { ...rec.attempt, phase: 'restart' } }
        : rec,
    );
  }
  const logMark = hostLogSize(def.home);
  const failed = async (message: string, exit: number): Promise<never> => {
    await revert(ctx, act, patchHome).catch((err: unknown) =>
      ctx.io.err(`  ALSO could not put the previous version back: ${(err as Error).message}`),
    );
    if (attemptId && act.previous !== undefined) {
      await updateRecord(patchHome, installerLog, (rec) =>
        afterFailure(
          rec,
          attemptId,
          act.build.version,
          { code: 'service', message, result: 'rolled-back' },
          Date.now(),
        ),
      );
    }
    discardBuild(patchHome, act.build.version);
    throw new InstallerError(exit, message);
  };
  try {
    await ops.start(def);
  } catch (err) {
    return failed((err as Error).message, EXIT.service);
  }
  // Do NOT trust the start command's exit status. `systemctl restart` and `launchctl kickstart`
  // both return 0 for a unit that comes up and dies immediately.
  const state = await settledRunState(ops, def, undefined, ctx.runStatePollMs);
  if (!state.running) {
    const tail = hostLogTail(def.home, 20, logMark);
    const said =
      tail.trim().length > 0 ? `\n  The host said:\n    ${tail.split('\n').join('\n    ')}` : '';
    return failed(
      `the service was started but is not running. ${state.detail}${said}\n` +
        `  Fix the cause, then restart it: ${RESTART_HELP}`,
      EXIT.notRunning,
    );
  }
  ctx.io.out(`  service started (pid ${state.pid ?? 'unknown'})`);
  return { pid: state.pid, logMark };
}
