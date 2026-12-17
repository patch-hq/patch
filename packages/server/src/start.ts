// Starting the server from a loaded config: the app, listening, and — when a relay
// is configured — the tunnel that makes it reachable through it (spec/10 § Relay).

import { hashedMachineId, readMachineId } from '@patch/wire/machine-id';
import { chmodSync, existsSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { basename, dirname, join } from 'node:path';
import type { FastifyInstance, FastifyListenOptions } from 'fastify';
import {
  LOOP_LAG_ALERT_MS,
  LOOP_LAG_LOG_MS,
  processLoopLag,
  watchLoopLag,
} from '@patch/wire/loop-lag';
import { buildAll } from './app.js';
import { BootGate } from './boot-gate.js';
import type { ServerConfig } from './config.js';
import { RelayService } from './relay-service.js';
import { firmwareStateFile, startFirmwareWatch } from './voice-firmware-watch.js';
import { startReleaseMirror } from './release-mirror.js';
import { githubTokenProblem } from './github-api.js';
import { RELEASE_REPO, readChannel } from './release-channel.js';
import { createSelfUpdater } from './self-update.js';
import { UpdateControl } from './update-control.js';
import { portInUseMessage } from './port-holder.js';
import { activatedFd } from './socket-activation.js';
import { decideBoot, readEnded } from './server-move/marker.js';
import { defaultKeysDir, exportKeys, platformKeyStore } from './secrets-key/index.js';
import { buildFrozen } from './server-move/frozen.js';
import { MoveService } from './server-move/service.js';

/** How the process ends; the real one is `process.exit`, a test's records the code. */
export type ExitProcess = (code: number) => void;

/** The longest a stop may take before the process exits regardless (spec/12 § Server restarts). */
export const SHUTDOWN_DEADLINE_MS = 15_000;

/**
 * The version an installed server is about to restart into: the installer swaps
 * `<home>/current` before it restarts the unit, so the release `current` points
 * at is the one that will run next. Null when it is the release already running
 * (a plain restart) or this is not an installed server. A present but unreadable
 * build-info.json throws: the going-away notice must not guess.
 */
export function readRestartTarget(
  home: string | undefined,
  running: string | undefined,
): string | null {
  if (!home) return null;
  let raw: string;
  try {
    raw = readFileSync(join(home, 'current', 'build-info.json'), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const version = (JSON.parse(raw) as { version?: unknown }).version;
  if (typeof version !== 'string' || version === '') {
    throw new Error(`${home}/current/build-info.json has no version`);
  }
  return version === running ? null : version;
}

interface Listener {
  listen(options: Record<string, unknown>): Promise<unknown>;
  address(): ReturnType<import('node:net').Server['address']>;
  log: { info(obj: object, msg: string): void };
}

/** Listen where the config says: the socket systemd holds, a Unix socket, or the port. */
async function listenWhere(target: Listener, config: ServerConfig): Promise<number> {
  const fd = activatedFd();
  try {
    if (fd !== undefined) {
      // systemd owns the socket and keeps it across restarts (socket-activation.ts).
      await target.listen({ fd });
      // Not for anything this process starts.
      delete process.env.LISTEN_PID;
      delete process.env.LISTEN_FDS;
    } else if (config.socketPath) {
      // A socket file left by a previous run would make listen fail with EADDRINUSE.
      rmSync(config.socketPath, { force: true });
      await target.listen({ path: config.socketPath });
      // Group-accessible so the reverse proxy (a different user) can connect.
      chmodSync(config.socketPath, 0o660);
    } else {
      await target.listen({ port: config.port, host: config.host });
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error(portInUseMessage(config.port), { cause: err });
    }
    throw err;
  }
  const address = target.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  if (fd !== undefined)
    target.log.info({ fd }, 'patch-server listening on the socket systemd holds');
  else if (config.socketPath)
    target.log.info({ socket: config.socketPath }, 'patch-server listening');
  else target.log.info({ port, host: config.host }, 'patch-server listening');
  return port;
}

export function listenOn(app: FastifyInstance, config: ServerConfig): Promise<number> {
  return listenWhere(
    {
      listen: (options) => app.listen(options as FastifyListenOptions),
      address: () => app.server.address(),
      log: app.log,
    },
    config,
  );
}

/** Listens with the gate, before the app exists, so the port answers "migrating" from the first moment. */
export function listenGate(
  gate: BootGate,
  config: ServerConfig,
  log: Listener['log'],
): Promise<number> {
  return listenWhere(
    {
      listen: (options) =>
        new Promise<void>((resolve, reject) => {
          gate.server.once('error', reject);
          gate.server.listen(options, () => {
            gate.server.off('error', reject);
            resolve();
          });
        }),
      address: () => gate.server.address(),
      log,
    },
    config,
  );
}

/** The progress token of a migration this server reports on its own healthz, or null when it is not migrating. */
export async function localMigration(config: ServerConfig, port: number): Promise<string | null> {
  const target = config.socketPath
    ? { socketPath: config.socketPath }
    : { host: '127.0.0.1', port };
  const body = await new Promise<{ migrating?: Record<string, unknown> } | null>((resolve) => {
    const req = http.get({ ...target, path: '/api/healthz', timeout: 5000 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(s));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
  const m = body?.migrating;
  return m ? [m.phase, m.chatsDone, m.chatsTotal, m.tick].join(':') : null;
}

/**
 * Close the app, telling hosts and surfaces first, then exit with `code`; the
 * process exits regardless once the deadline passes. Nothing a restart waits on
 * may hold it open for long: everything an outage costs is counted from here.
 */
export function stopAndExit(
  app: FastifyInstance,
  code: number,
  exit: ExitProcess = (c) => process.exit(c),
): void {
  const deadline = setTimeout(() => {
    app.log.error(
      { deadlineMs: SHUTDOWN_DEADLINE_MS },
      'patch-server: shutdown overran its deadline; exiting',
    );
    exit(1);
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  app
    .close()
    .then(() => {
      clearTimeout(deadline);
      exit(code);
    })
    .catch((err: unknown) => {
      app.log.error({ err }, 'patch-server: shutdown failed');
      exit(1);
    });
}

/** SIGTERM and SIGINT stop the app with the going-away notice (app.ts preClose) rather than killing it with every socket open. */
export function exitOnSignals(app: FastifyInstance, exit?: ExitProcess): void {
  let stopping = false;
  const stop = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, 'patch-server stopping: telling hosts and surfaces');
    stopAndExit(app, 0, exit);
  };
  const onTerm = (): void => stop('SIGTERM');
  const onInt = (): void => stop('SIGINT');
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInt);
  app.server.once('close', () => {
    process.off('SIGTERM', onTerm);
    process.off('SIGINT', onInt);
  });
}

/** The data folder is mid-move in a way that must not run; the process exits with `EXIT_MOVE_REFUSED`. */
export class MoveRefusal extends Error {}
/** Exit code for a folder that may not run: a service manager must not restart it (`RestartPreventExitStatus`). */
export const EXIT_MOVE_REFUSED = 78;
/** Exit code for a restart the move asks for (frozen, or back from frozen): any manager restarts it. */
export const EXIT_RESTART = 75;

/** A boot that ended at once (handed over): the process has been asked to exit with `code`. */
export class ServerNotStarted extends Error {
  constructor(readonly code: number) {
    super(`patch-server did not start; exit ${code}`);
  }
}

export async function startServer(
  config: ServerConfig,
  logger: boolean | object = { level: process.env.LOG_LEVEL ?? 'info' },
  exit: ExitProcess = (code) => process.exit(code),
): Promise<{ app: FastifyInstance; relay?: RelayService; port: number }> {
  const boot = decideBoot(config.dataDir);
  if (boot.kind === 'handed-over') {
    console.error(`[patch-server] ${boot.message}`);
    exit(0);
    throw new ServerNotStarted(0);
  }
  if (boot.kind === 'refused') throw new MoveRefusal(boot.message);
  const relay = config.relayUrl
    ? new RelayService({ dataDir: config.dataDir, url: config.relayUrl })
    : undefined;
  let stopFor: (code: number) => void = () => undefined;
  const moves = new MoveService({
    dataDir: config.dataDir,
    ...(relay && config.relayUrl
      ? {
          relay: {
            url: config.relayUrl,
            info: () => relay.info(),
            connected: () => relay.status().connected,
          },
        }
      : {}),
    keys: () => exportKeys(config.dataDir, defaultKeysDir(), platformKeyStore),
    managed: process.env.PATCH_SERVICE_MANAGER !== undefined,
    machineId: hashedMachineId(readMachineId()),
    releasePublished: () =>
      existsSync(
        join(
          process.env.PATCH_DOWNLOADS_DIR ?? '/app/downloads',
          'server-release',
          'patch-server.tar.gz',
        ),
      ),
    previous: readEnded(config.dataDir),
    lifecycle: {
      freeze: () => stopFor(EXIT_RESTART),
      resume: () => stopFor(EXIT_RESTART),
      release: () => stopFor(0),
    },
  });
  if (boot.kind === 'frozen') {
    const app = await buildFrozen({ dataDir: config.dataDir, moves, logger });
    stopFor = (code) => stopAndExit(app, code, exit);
    if (relay) app.addHook('onClose', async () => relay.stop());
    const port = await listenOn(app, config);
    relay?.start(`http://127.0.0.1:${port}`);
    app.log.warn('patch-server is FROZEN for a move: serving only the move');
    exitOnSignals(app, exit);
    return { app, ...(relay ? { relay } : {}), port };
  }
  // One switch for every part of Patch; the app wires it to account settings.
  const updateControl = new UpdateControl({ dataDir: config.dataDir });
  // Listening comes first: the migration can take many minutes, and a port that does not answer reads as a
  // dead server. The gate says "migrating" with progress until the app is ready, then passes traffic through.
  const gate = new BootGate();
  const bootLog = {
    info: (obj: object, msg: string) =>
      console.log(JSON.stringify({ level: 30, time: Date.now(), ...obj, msg })),
  };
  gate.stopOnSignals(exit, (msg) => bootLog.info({}, msg));
  const gatePort = await listenGate(gate, config, bootLog);
  const { app, issueFiler, audioCalls, checkVoiceFirmware } = await buildAll({
    boot: gate,
    ...(config.socketPath && dirname(config.socketPath) === config.dataDir
      ? { keepInDataDir: [basename(config.socketPath)] }
      : {}),
    logger,
    dataDir: config.dataDir,
    updateControl,
    internalToken: config.internalToken,
    ...(config.webhooks
      ? { webhookRequestRetentionDays: config.webhooks.requestRetentionDays }
      : {}),
    restartTarget: () =>
      readRestartTarget(process.env.PATCH_SERVER_HOME, process.env.PATCH_VERSION),
    moves,
    ...(relay ? { relay } : {}),
  });
  stopFor = (code) => stopAndExit(app, code, exit);
  // The process is about to die, so the report is queued synchronously and files
  // on the next start. This only observes: Node still exits as it would have.
  process.on('uncaughtExceptionMonitor', (err) => {
    issueFiler.reportAuto({
      kind: 'uncaught',
      message: err.message,
      stack: err.stack,
      surface: 'server',
    });
  });
  // Registered before listening: Fastify refuses hooks on a running instance.
  if (relay) app.addHook('onClose', async () => relay.stop());
  // Measurement only (spec/07 § A dropped call comes back): a stalled loop
  // cannot answer a heartbeat, so a stall is logged, with how long it was, and
  // counted for /api/healthz. Past a second it is an error: calls start late.
  const stopLoopLag = watchLoopLag({
    thresholdMs: LOOP_LAG_LOG_MS,
    onLag: (lagMs) => {
      processLoopLag.record(lagMs);
      if (lagMs > LOOP_LAG_ALERT_MS) {
        app.log.error({ lagMs }, 'server event loop STALLED over a second');
      } else {
        app.log.warn({ lagMs }, 'server event loop stalled');
      }
    },
  });
  app.addHook('onClose', async () => stopLoopLag());
  let stopMirror: (() => void) | undefined;
  app.addHook('onClose', async () => stopMirror?.());
  let stopFirmwareWatch: (() => void) | undefined;
  app.addHook('onClose', async () => stopFirmwareWatch?.());
  app.addHook('onClose', async () => gate.close());
  await app.ready();
  gate.handOver();
  const port = gatePort;
  if (relay) {
    // The tunnel ends on this process's own loopback, so it starts once that listens.
    relay.start(`http://127.0.0.1:${port}`);
    app.log.info({ channel: relay.info().channel }, 'reachable through the relay');
  }
  // Follows the project's releases unless the operator turned that off
  // (`patch-server channel off`); the channel file is read on every check.
  // A server installed by its installer (PATCH_SERVER_HOME set) also installs the
  // releases it mirrors (self-update.ts).
  const downloadsDir = process.env.PATCH_DOWNLOADS_DIR ?? '/app/downloads';
  const home = process.env.PATCH_SERVER_HOME;
  const running = process.env.PATCH_VERSION;
  // Release checks go to api.github.com, which allows 60 requests an hour without a token.
  const noToken = githubTokenProblem();
  if (noToken && readChannel(config.dataDir) !== 'off') app.log.error(noToken);
  stopMirror = startReleaseMirror({
    repo: RELEASE_REPO,
    channel: () => readChannel(config.dataDir),
    downloadsDir,
    // With the switch off, a check only notes which release is available.
    hold: () => !updateControl.mayUpdate(),
    onCheckNow: (checkNow) => {
      updateControl.onUpdateAllRequested(checkNow);
    },
    log: (msg) => app.log.info(msg),
    logError: (msg) => app.log.warn(msg),
    ...(home && running
      ? {
          afterCheck: createSelfUpdater({
            home,
            downloadsDir,
            running,
            busy: () => audioCalls.active() > 0,
            migrating: () => localMigration(config, port),
            log: (msg) => app.log.info(msg),
            logError: (msg) => app.log.error(msg),
          }),
        }
      : {}),
  });
  // A new voice-device firmware release is announced to connected devices at once.
  stopFirmwareWatch = startFirmwareWatch({
    stateFile: firmwareStateFile(config.dataDir),
    nudge: () => checkVoiceFirmware(),
    log: (msg) => app.log.info(msg),
    logError: (msg) => app.log.error(msg),
  });
  exitOnSignals(app, exit);
  return { app, ...(relay ? { relay } : {}), port };
}
