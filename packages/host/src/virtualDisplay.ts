// The virtual display a headless Linux host opens for the agent browser (spec/02 § Browser). An X
// server started without an authority file lets every user of the machine watch its windows and type
// into them, and one on a number chosen beforehand can be impersonated by whoever takes that number
// first. So this one admits only clients holding a cookie made for it, and picks its own number.

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { privateDir } from '@patch/wire/private-dir';

const READY_TIMEOUT_MS = 5000;
const X11_SOCKET_DIR = '/tmp/.X11-unix';
const COOKIE_NAME = 'MIT-MAGIC-COOKIE-1';
/** Xauthority's address family that matches any address; with an empty number, any display. */
const FAMILY_WILD = 0xffff;

export interface VirtualDisplay {
  process: ChildProcess;
  /** What a client needs to open the display. */
  env: { DISPLAY: string; XAUTHORITY: string };
}

export interface VirtualDisplayOptions {
  /** `<patchHome>/run`, the folder only the host's user can open: the cookie lives here. */
  runDir: string;
  /** Tests only: how long the display has to come up, and where X servers put their sockets. */
  timeoutMs?: number;
  socketDir?: string;
}

/** One Xauthority entry: a big-endian family, then address, number, name and data, each length-prefixed. */
export function xauthorityEntry(cookie: Buffer): Buffer {
  const u16 = (n: number): Buffer => {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n);
    return b;
  };
  const field = (b: Buffer): Buffer => Buffer.concat([u16(b.length), b]);
  const none = Buffer.alloc(0);
  return Buffer.concat([
    u16(FAMILY_WILD),
    field(none),
    field(none),
    field(Buffer.from(COOKIE_NAME)),
    field(cookie),
  ]);
}

function writeXauthority(runDir: string): string {
  privateDir(runDir);
  const path = join(runDir, 'browser.xauth');
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, xauthorityEntry(randomBytes(16)), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
  return path;
}

/** Whoever owns the socket folder can swap a display's socket for their own, unless it is sticky and root's. */
function checkSocketDir(dir: string): void {
  const st = lstatSync(dir);
  const ours = st.uid === 0 || st.uid === process.getuid?.();
  const othersCanReplace = (st.mode & 0o022) !== 0 && (st.mode & 0o1000) === 0;
  if (!st.isDirectory() || !ours || othersCanReplace) {
    throw new Error(
      `browser: ${dir} is not safe to open a display in: another user of this machine could replace ` +
        'its sockets. It must be a folder owned by root with mode 1777.',
    );
  }
}

/** Starts Xvfb and resolves once it answers a client holding the cookie. Rejects, with Xvfb gone, otherwise. */
export async function startVirtualDisplay(opts: VirtualDisplayOptions): Promise<VirtualDisplay> {
  const authFile = writeXauthority(opts.runDir);
  const timeoutMs = opts.timeoutMs ?? READY_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const child = spawn(
    'Xvfb',
    ['-displayfd', '3', '-auth', authFile, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  const said = (): string => (stderr.trim() ? `: ${stderr.trim()}` : '');

  let timer: NodeJS.Timeout | undefined;
  const failed = new Promise<never>((_, reject) => {
    child.once('error', (err) =>
      reject(new Error(`browser: Xvfb could not start: ${err.message}`)),
    );
    child.once('close', (code, signal) =>
      reject(new Error(`browser: Xvfb exited (${signal ?? code}) before it was ready${said()}`)),
    );
    timer = setTimeout(
      () => reject(new Error(`browser: Xvfb was not ready within ${timeoutMs} ms${said()}`)),
      timeoutMs,
    );
  });
  failed.catch(() => undefined);

  try {
    const env = {
      DISPLAY: `:${await Promise.race([readDisplayNumber(child.stdio[3] as Readable), failed])}`,
      XAUTHORITY: authFile,
    };
    checkSocketDir(opts.socketDir ?? X11_SOCKET_DIR);
    // Xvfb names its number a beat before it serves clients, which reads to a launched browser as
    // "Missing X server". `xdpyinfo` round-trips a real request, cookie included.
    for (;;) {
      const probe = spawnSync('xdpyinfo', ['-display', env.DISPLAY], {
        env: { ...process.env, ...env },
        timeout: Math.max(1, deadline - Date.now()),
      });
      // Also lets an exit that happened during the probe be seen before its answer is believed.
      await Promise.race([new Promise((r) => setTimeout(r, 50)), failed]);
      if (probe.error && (probe.error as NodeJS.ErrnoException).code !== 'ETIMEDOUT')
        throw probe.error;
      const running = child.exitCode === null && child.signalCode === null;
      if (probe.status === 0 && running) return { process: child, env };
    }
  } catch (err) {
    child.kill('SIGKILL');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** The number Xvfb writes, with a newline, on the descriptor `-displayfd` names. */
function readDisplayNumber(pipe: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    pipe.setEncoding('utf8');
    pipe.on('error', reject);
    pipe.on('data', (chunk: string) => {
      text += chunk;
      if (!text.includes('\n')) return;
      const number = text.trim();
      if (/^\d+$/.test(number)) resolve(number);
      else reject(new Error(`browser: Xvfb gave an unreadable display number: ${number}`));
    });
  });
}
