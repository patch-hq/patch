// The server this Mac runs for itself (spec/05 § Desktop first run, "On this
// Mac"). The release the app carries is started exactly as the box's installer
// starts one — through its own launcher, against a home of its own — with the
// Node the app carries, listening on loopback only. The host on this Mac talks to it
// there, the app through a door of its own (`local-door.ts`), and a phone reaches it
// through the relay (`PATCH_RELAY_URL`).

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { copyFile, cp } from 'node:fs/promises';
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { askLocalServer } from '@patch/wire/local-server';
import { openDoor } from './local-door.js';
import { layOutRelease, serverPlist, type ServiceControl } from './server-service.js';

export interface LocalServerOptions {
  /** The server release the app carries (`patch-server`, `server/`, `web/`, `build-info.json`). */
  releaseDir: string;
  /** Where this server keeps everything: `data/`, `downloads/`, `logs/`. */
  home: string;
  port: number;
  /** Lets a phone reach this server (`ws(s)://` address of a relay). */
  relayUrl?: string;
  /** Host builds to serve from `downloads/`, for the host on this Mac to install from. */
  hostArtifacts?: string;
  /** The Node that runs it: the one the app carries (`resources/node`). */
  nodePath: string;
  startTimeoutMs?: number;
}

export interface LocalServer {
  /** Where the app reaches it: the app's own door. */
  origin: string;
  /** Its lasting address on this computer, for the host here and for anything a person copies. */
  address: string;
  /** Closes the door, and stops the server this call started; one that was already running is left alone. */
  stop(): Promise<void>;
}

/**
 * A port nothing is listening on, to keep for good once chosen. Drawn from
 * below the OS's ephemeral range (Linux 32768+, macOS 49152+): the kernel hands
 * ephemeral ports to every outbound connection, so one probed free there can be
 * taken before the server binds it.
 */
export function freePort(): Promise<number> {
  const tryPort = (left: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const port = 20000 + Math.floor(Math.random() * 10000);
      const probe = createServer();
      probe.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && left > 0) tryPort(left - 1).then(resolve, reject);
        else reject(e);
      });
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(port)));
    });
  return tryPort(20);
}

interface Health {
  gitSha?: string;
}

/** What answers on the port, which can be any program: read only for the build it says it is. */
async function healthz(address: string): Promise<Health | null> {
  try {
    const res = await fetch(`${address}/api/healthz`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? ((await res.json()) as Health) : null;
  } catch {
    return null;
  }
}

/** What the server whose home this is answers, by the socket only it can listen on; null while it is not up. */
const ownHealth = (home: string): Promise<Health | null> =>
  askLocalServer<Health>(join(home, 'data'), '/api/healthz').then(
    ({ status, json }) => (status === 200 ? json : null),
    () => null,
  );

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The pid a previous app instance recorded for the server it started, if it is still running. */
function leftoverPid(pidFile: string): number | null {
  if (!existsSync(pidFile)) return null;
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  return Number.isInteger(pid) && pid > 1 && alive(pid) ? pid : null;
}

/** Stop a server left by a previous app instance and wait for its port to go quiet. */
async function stopLeftover(pid: number, address: string, port: number): Promise<void> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wait = async (ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!alive(pid) && (await healthz(address)) === null) return true;
      await sleep(100);
    }
    return false;
  };
  try {
    process.kill(pid, 'SIGTERM');
    if (await wait(5000)) return;
    process.kill(pid, 'SIGKILL');
  } catch (e) {
    throw new Error(
      `A Patch server left by an earlier launch (pid ${pid}) is holding port ${port} and could not be stopped: ${(e as Error).message}. Quit it and relaunch.`,
    );
  }
  if (await wait(3000)) return;
  throw new Error(
    `A Patch server left by an earlier launch (pid ${pid}) is still holding port ${port} after being killed. Quit it and relaunch.`,
  );
}

function tail(file: string, lines = 15): string {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
}

/** Copy each file in `from` into `to` unless an identical-size copy is already there. */
async function seed(from: string, to: string): Promise<void> {
  if (!existsSync(from)) {
    throw new Error(
      `This build of Patch carries no host builds (${from} is missing), so it cannot set up a host on this Mac.`,
    );
  }
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dest = join(to, name);
    if (statSync(src).isDirectory()) await cp(src, dest, { recursive: true });
    else if (!existsSync(dest) || statSync(dest).size !== statSync(src).size)
      await copyFile(src, dest);
  }
}

/**
 * The local-admin secret of the server whose home is `opts.home`, which making its
 * account takes. Asked of the server's own launcher, which knows where it is kept.
 */
export function readLocalSecret(
  opts: Pick<LocalServerOptions, 'releaseDir' | 'home' | 'nodePath'>,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/sh',
      [join(opts.releaseDir, 'patch-server'), 'local-secret'],
      {
        env: {
          PATH: process.env['PATH'] ?? '/usr/bin:/bin',
          PATCH_SERVER_HOME: opts.home,
          PATCH_NODE: opts.nodePath,
        },
      },
      (err, stdout, stderr) => {
        const secret = stdout.trim();
        if (err || !secret) {
          reject(
            new Error(
              `This computer’s Patch server did not give its local secret: ${stderr.trim() || err?.message || 'it printed nothing'}`,
            ),
          );
          return;
        }
        resolve(secret);
      },
    );
  });
}

export async function startLocalServer(opts: LocalServerOptions): Promise<LocalServer> {
  const launcher = join(opts.releaseDir, 'patch-server');
  if (!existsSync(launcher))
    throw new Error(`There is no server release at ${opts.releaseDir} (no patch-server launcher).`);
  const address = `http://127.0.0.1:${opts.port}`;
  const ourSha = (
    JSON.parse(readFileSync(join(opts.releaseDir, 'build-info.json'), 'utf8')) as { gitSha: string }
  ).gitSha;

  for (const d of ['data', 'downloads', 'logs']) mkdirSync(join(opts.home, d), { recursive: true });
  if (opts.hostArtifacts) await seed(opts.hostArtifacts, join(opts.home, 'downloads'));

  const pidFile = join(opts.home, 'server.pid');
  let running = await healthz(address);
  if (running !== null) {
    // Answering, and we recorded starting it: a previous app instance died without
    // stopping it. Replace it rather than inherit a server nobody can stop.
    const pid = leftoverPid(pidFile);
    if (pid !== null) {
      await stopLeftover(pid, address, opts.port);
      running = await healthz(address);
    }
  }
  if (running !== null) {
    if (running.gitSha !== ourSha) {
      throw new Error(
        `Port ${opts.port} is already answering as a different Patch server (build ${running.gitSha}, this app carries ${ourSha}). Quit that one first.`,
      );
    }
    if ((await ownHealth(opts.home)) === null) {
      throw new Error(
        `Something other than this computer’s Patch server is answering on port ${opts.port}. Quit it, then open Patch again.`,
      );
    }
    const door = await openDoor(join(opts.home, 'data'));
    return { origin: door.origin, address, stop: door.close };
  }

  const logFile = join(opts.home, 'logs', 'server.log');
  const log = openSync(logFile, 'a');
  const child: ChildProcess = spawn('/bin/sh', [launcher], {
    stdio: ['ignore', log, log],
    env: {
      PATH: process.env['PATH'] ?? '/usr/bin:/bin',
      HOME: process.env['HOME'] ?? opts.home,
      PATCH_SERVER_HOME: opts.home,
      PATCH_NODE: opts.nodePath,
      PORT: String(opts.port),
      HOST: '127.0.0.1',
      ...(opts.relayUrl ? { PATCH_RELAY_URL: opts.relayUrl } : {}),
    },
  });
  if (child.pid) writeFileSync(pidFile, String(child.pid));
  let exited: number | null | undefined;
  child.once('exit', (code) => {
    exited = code;
    rmSync(pidFile, { force: true });
  });
  child.once('error', (e) => {
    exited = -1;
    process.stderr.write(`[patch] could not start the server: ${e.message}\n`);
  });

  const stop = async (): Promise<void> => {
    if (exited !== undefined) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill('SIGTERM');
    });
  };

  const deadline = Date.now() + (opts.startTimeoutMs ?? 30_000);
  while (Date.now() < deadline) {
    if (exited !== undefined) {
      throw new Error(
        `The server exited (${exited}) while starting. The end of ${logFile}:\n${tail(logFile)}`,
      );
    }
    if ((await ownHealth(opts.home)) !== null) {
      const door = await openDoor(join(opts.home, 'data'));
      return {
        origin: door.origin,
        address,
        stop: () => Promise.all([door.close(), stop()]).then(() => undefined),
      };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  await stop();
  throw new Error(
    `The server did not answer on ${address} within ${(opts.startTimeoutMs ?? 30_000) / 1000}s. The end of ${logFile}:\n${tail(logFile)}`,
  );
}

export interface LocalServiceOptions extends LocalServerOptions {
  /** The user's home directory, where the launchd agent is registered. */
  userHome: string;
  /** The app's bundle id, named in the agent so macOS shows it as the app. */
  appId: string;
  service: ServiceControl;
}

/**
 * The same server as a launchd agent of its own (spec/11 § Server on a Mac). The
 * release the app carries is installed into the home, the agent registered and
 * started, and the app is left only a window onto it: `stop` closes its door, and
 * quitting the app leaves the server running.
 */
export async function startLocalService(opts: LocalServiceOptions): Promise<LocalServer> {
  const launcher = join(opts.releaseDir, 'patch-server');
  if (!existsSync(launcher))
    throw new Error(`There is no server release at ${opts.releaseDir} (no patch-server launcher).`);
  const address = `http://127.0.0.1:${opts.port}`;
  const info = JSON.parse(readFileSync(join(opts.releaseDir, 'build-info.json'), 'utf8')) as {
    gitSha: string;
    release: string;
  };

  const moved = await layOutRelease(opts.home, opts.releaseDir, info.release);
  if (opts.hostArtifacts) await seed(opts.hostArtifacts, join(opts.home, 'downloads'));

  const running = await healthz(address);
  if (running !== null && running.gitSha !== info.gitSha && !(await opts.service.loaded())) {
    throw new Error(
      `Port ${opts.port} is already answering as a Patch server that is not this Mac's (build ${running.gitSha}). Quit it first.`,
    );
  }
  await opts.service.install(
    serverPlist(
      {
        home: opts.home,
        nodePath: opts.nodePath,
        port: opts.port,
        relayUrl: opts.relayUrl,
        appId: opts.appId,
      },
      opts.userHome,
    ),
    moved,
  );

  const logFile = join(opts.home, 'logs', 'server.log');
  const timeout = opts.startTimeoutMs ?? 30_000;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if ((await ownHealth(opts.home))?.gitSha === info.gitSha) {
      const door = await openDoor(join(opts.home, 'data'));
      return { origin: door.origin, address, stop: door.close };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(
    `The server did not report build ${info.gitSha} on ${address} within ${timeout / 1000}s. The end of ${logFile}:\n${tail(logFile)}`,
  );
}
