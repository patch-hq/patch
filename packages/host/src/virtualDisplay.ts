// The virtual display a headless Linux host opens for the agent browser (spec/02 § Browser). An X
// server started without an authority file lets every user of the machine watch its windows and type
// into them, and one on a number chosen beforehand can be impersonated by whoever takes that number
// first. So this one admits only clients holding a cookie made for it, and picks its own number.

import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { privateDir } from '@patch/wire/private-dir';

const READY_TIMEOUT_MS = 5000;
const X11_SOCKET_DIR = '/tmp/.X11-unix';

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

/**
 * One Xauthority entry: family 0xffff with an empty address and number matches every display, then
 * the cookie's name and data. Each field follows its two-byte length.
 */
export function xauthorityEntry(cookie: Buffer): Buffer {
  const field = (b: Buffer): Buffer => Buffer.concat([Buffer.from([0, b.length]), b]);
  const any = field(Buffer.alloc(0));
  const name = field(Buffer.from('MIT-MAGIC-COOKIE-1'));
  return Buffer.concat([Buffer.from([0xff, 0xff]), any, any, name, field(cookie)]);
}

function writeXauthority(runDir: string): string {
  privateDir(runDir);
  const path = join(runDir, 'browser.xauth');
  writeFileSync(path, xauthorityEntry(randomBytes(16)), { mode: 0o600 });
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

/**
 * Starts Xvfb and resolves once it is up: it writes its number on the descriptor `-displayfd` names
 * only when it is about to serve clients. Rejects, with Xvfb gone, otherwise.
 */
export async function startVirtualDisplay(opts: VirtualDisplayOptions): Promise<VirtualDisplay> {
  const authFile = writeXauthority(opts.runDir);
  const timeoutMs = opts.timeoutMs ?? READY_TIMEOUT_MS;
  const child = spawn(
    'Xvfb',
    ['-displayfd', '3', '-auth', authFile, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    const number = await new Promise<string>((resolve, reject) => {
      const fail = (what: string): void => {
        const said = stderr.trim();
        reject(new Error(`browser: Xvfb ${what}${said && `: ${said}`}`));
      };
      child.once('error', reject);
      child.once('close', (code, signal) => fail(`exited (${signal ?? code}) before it was ready`));
      timer = setTimeout(() => fail(`was not ready within ${timeoutMs} ms`), timeoutMs);
      let text = '';
      const pipe = child.stdio[3] as Readable;
      pipe.on('error', reject);
      pipe.setEncoding('utf8').on('data', (chunk: string) => {
        text += chunk;
        if (text.includes('\n')) resolve(text.trim());
      });
    });
    checkSocketDir(opts.socketDir ?? X11_SOCKET_DIR);
    return { process: child, env: { DISPLAY: `:${number}`, XAUTHORITY: authFile } };
  } catch (err) {
    child.kill('SIGKILL');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
