import { logStalls } from './stallWatch.js';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { join } from 'node:path';
import pino, { type Logger } from 'pino';
import {
  LOOP_LAG_ALERT_MS,
  LOOP_LAG_LOG_MS,
  processLoopLag,
  watchLoopLag,
} from '@patch/wire/loop-lag';
import { validateKokoroModel } from './audio/kokoro.js';
import { validateVadModel } from './audio/vad.js';
import { validateWhisperCredentials } from './audio/whisper.js';
import { verifyRipgrep } from './hostSearch/index.js';
import { installCrashGuard } from './crashGuard.js';
import { bundledBuildInfo } from './installPaths.js';
import { checkLaunchPath } from './launchPath.js';
import type { loadConfig } from './config.js';
import { chatTokenSecret, localKeyPath, mintLocalKey } from './localKey.js';
import { rotateLog, type RotateOptions } from './logRotate.js';
import { readDaemonKey, registerHost, writeDaemonKey } from './registration.js';
import { recordFinished, recordShutdown, recordStart, type StartReason } from './runDiag.js';
import { ServerCredential } from './serverCredential.js';
import type { MainTestHooks } from './testing.js';
import { BUILD_TARGET, BUILT_AT, GIT_SHA, VERSION } from './version.js';

type HostConfig = ReturnType<typeof loadConfig>;

/** Rejects with the listen error (EADDRINUSE) when something already holds the port. */
async function assertHealthzPortFree(host: string, port: number): Promise<void> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, host, () => resolve());
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
}

const loggerOptions: pino.LoggerOptions = {
  level: process.env['LOG_LEVEL'] ?? 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'localKey',
      '*.localKey',
      'oauthAccessToken',
      '*.oauthAccessToken',
      'credential',
      'auth',
      'token',
      '*.token',
      'fcmToken',
      '*.fcmToken',
    ],
    remove: true,
  },
};

export interface BootInfra {
  logger: Logger;
  /** Why this host started and how the last one ended; undefined when the run record could not be read (which is logged). */
  startReason: StartReason | undefined;
  /** Records why the host is stopping, then logs it. */
  noteShutdown: (
    via: string,
    caller: string,
    extra?: Record<string, unknown>,
    /** The chat that was allowed to stop this host, to be told when it is back. */
    askedBy?: string,
  ) => void;
  /** Marks the stop as finished: the last act of an orderly stop. */
  noteFinished: () => void;
  /** Stops the timers and closes the healthz listener. */
  dispose: () => void;
}

/** Single-instance lock first: a second host dies here with EADDRINUSE before touching shared state. */
export async function startBootInfra(
  config: HostConfig,
  opts: { logStream?: MainTestHooks['logStream'] },
): Promise<BootInfra> {
  if (config.healthzPort !== null) {
    await assertHealthzPortFree(config.healthzHost, config.healthzPort);
  }
  // A speech engine that runs on this host has its model validated eagerly,
  // before the listener is up: a missing model aborts boot with a clear error.
  // A hosted engine's key is the account's and arrives with the first settings
  // snapshot; a session that needs one is refused naming the key.
  validateWhisperCredentials(config.audio);
  validateKokoroModel(config.audio);
  // An installed host's VAD model comes from the voice component, which may not
  // be installed yet: that is reported when a voice session asks for it.
  if (bundledBuildInfo() === undefined || config.audio.vadModelPath !== undefined) {
    validateVadModel(config.audio);
  }

  // File search runs on the ripgrep that ships with the host; one that cannot run aborts boot.
  await verifyRipgrep();

  const logger = opts.logStream ? pino(loggerOptions, opts.logStream) : pino(loggerOptions);
  const launchMove = checkLaunchPath(config.patchHome, process.execPath);
  if (launchMove) {
    logger.warn(
      launchMove,
      'patch-daemon: host launch path changed — anything that allow-lists the old path (process killers, firewalls, permissions) must be updated or it will act on this host',
    );
  }
  // The run record is re-derivable: a failure to write it is logged loudly and
  // never stops the host.
  const noteShutdown: BootInfra['noteShutdown'] = (via, caller, extra = {}, askedBy) => {
    logger.warn({ via, caller, ...extra }, 'patch-daemon: shutdown requested');
    try {
      recordShutdown(config.patchHome, { via, caller }, askedBy);
    } catch (err) {
      logger.error({ err }, 'patch-daemon: could not record the shutdown reason');
    }
  };
  const noteFinished: BootInfra['noteFinished'] = () => {
    try {
      recordFinished(config.patchHome);
    } catch (err) {
      logger.error({ err }, 'patch-daemon: could not record that the stop finished');
    }
  };
  process.on('uncaughtException', (err) => {
    const e = err as NodeJS.ErrnoException;
    if (e?.code === 'EPIPE' && e.syscall === 'write') return;
    noteShutdown('uncaughtException', `crash: ${(err as Error)?.message ?? String(err)}`);
  });
  installCrashGuard(logger);
  let startReason: StartReason | undefined;
  try {
    const { reason, storm } = recordStart(config.patchHome, VERSION);
    startReason = reason;
    logger.info(
      {
        startKind: reason.kind,
        version: VERSION,
        pid: process.pid,
        ppid: process.ppid,
        previousExit: reason.previousExit,
      },
      `patch-daemon: start — ${reason.kind}`,
    );
    if (storm) {
      logger.warn(
        { ...storm, startKind: reason.kind },
        `patch-daemon: restart storm — ${storm.count} starts in ${storm.windowMs / 1000}s`,
      );
    }
  } catch (err) {
    logger.error({ err }, 'patch-daemon: could not read or write the run record');
  }

  const tcp: Server = createHttpServer((req, res) => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          version: VERSION,
          gitSha: GIT_SHA,
          builtAt: BUILT_AT,
          ...(BUILD_TARGET !== undefined ? { target: BUILD_TARGET } : {}),
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const healthzPort = config.healthzPort;
  if (healthzPort !== null) {
    await new Promise<void>((resolve, reject) => {
      tcp.once('error', reject);
      tcp.listen(healthzPort, config.healthzHost, () => resolve());
    });
    logger.info(
      { host: config.healthzHost, port: healthzPort },
      'patch-daemon healthz listening on TCP',
    );
  } else {
    logger.info('patch-daemon healthz TCP listener off (local socket only)');
  }

  // The service manager appends stdout/stderr to daemon.log for ever; cap it.
  // access.log is routine request noise, kept short.
  const logs: Array<[string, RotateOptions]> = [
    [join(config.patchHome, 'logs', 'daemon.log'), {}],
    [join(config.patchHome, 'logs', 'access.log'), { maxBytes: 5 * 1024 * 1024, generations: 1 }],
  ];
  const rotateDaemonLog = (): void => {
    for (const [path, opts] of logs) {
      try {
        if (rotateLog(path, opts)) logger.info({ path }, 'log rotated');
      } catch (e) {
        logger.error({ path, err: (e as Error).message }, 'log rotation failed');
      }
    }
  };
  rotateDaemonLog();
  const rotation = setInterval(rotateDaemonLog, 60 * 60_000);
  rotation.unref();
  // Measurement only: a stalled loop cannot answer a heartbeat, so a stall is
  // logged, with how long it was, and counted for the control socket's
  // /healthz. Past a second it is an error.
  // When the loop stops for a second, a worker thread profiles it and logs what it was doing (stallWatch.ts).
  const stalls = logStalls(logger);
  const stopLoopLag = watchLoopLag({
    thresholdMs: LOOP_LAG_LOG_MS,
    onTick: stalls.beat,
    onLag: (lagMs) => {
      processLoopLag.record(lagMs);
      if (lagMs > LOOP_LAG_ALERT_MS)
        logger.error({ lagMs }, 'host event loop STALLED over a second');
      else logger.warn({ lagMs }, 'host event loop stalled');
    },
  });

  return {
    logger,
    startReason,
    noteShutdown,
    noteFinished,
    dispose: () => {
      clearInterval(rotation);
      stopLoopLag();
      stalls.stop();
      tcp.close();
    },
  };
}

export interface HostIdentity {
  /** This host's id. Stamped on every frame this host emits. */
  selfHostId: string;
  /** The account's public key (the `sub` of daemon.key); voice tokens are verified against it. */
  accountPublicKey: string;
  credential: ServerCredential;
  /** Minted fresh on every start; the host caller's bearer on the local control socket. */
  localKey: string;
  /** What each chat's token is derived from (`control/caller.ts`); the same across restarts, as the chats' processes are. */
  chatTokenSecret: Buffer;
}

/** Read `daemon.key`, running the QR pairing flow when there is none, and mint the local control key. */
export async function pairHost(
  config: HostConfig,
  logger: Logger,
  serverUrl: () => string,
): Promise<HostIdentity> {
  let daemonKey = readDaemonKey(config.patchHome);
  if (daemonKey === undefined) {
    logger.warn('patch-daemon: no daemon.key found — starting QR registration');
    const prePairedNonce = process.env['PATCH_PAIR_NONCE'];
    const reg = await registerHost({
      serverUrl: serverUrl(),
      patchHome: config.patchHome,
      logger,
      ...(prePairedNonce !== undefined && prePairedNonce.length > 0 ? { prePairedNonce } : {}),
    });
    writeDaemonKey(config.patchHome, reg.daemonKey);
    daemonKey = reg.daemonKey;
    logger.info({ hostId: reg.hostId }, 'patch-daemon: registered, daemon.key written');
  }

  const localKey = mintLocalKey(config.patchHome);
  logger.info({ path: localKeyPath(config.patchHome) }, 'patch-daemon: local control key minted');

  const seg = daemonKey.split('.')[1];
  if (seg === undefined) throw new Error('daemon.key: malformed JWT (no payload segment)');
  const payload = JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')) as {
    sub?: unknown;
    daemon_id?: unknown;
  };
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('daemon.key: payload has no `sub` (account public key)');
  }
  // An unaddressed frame would be attributed to whichever host the surface
  // guessed, so a host that cannot state its own id must not start.
  if (typeof payload.daemon_id !== 'string' || payload.daemon_id.length === 0) {
    throw new Error("daemon.key: payload has no `daemon_id` (this host's identity)");
  }
  return {
    selfHostId: payload.daemon_id,
    accountPublicKey: payload.sub,
    credential: new ServerCredential(config.patchHome, daemonKey, logger),
    localKey,
    chatTokenSecret: chatTokenSecret(config.patchHome),
  };
}
