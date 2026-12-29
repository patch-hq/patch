// The ripgrep every host search runs on: the prebuilt binary that ships with
// the host (`@vscode/ripgrep`), never one found on PATH.

import { execFile, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { rgPath } from '@vscode/ripgrep';

/** Hidden files are searched like any others; `.git` never is. */
export const RG_COMMON_ARGS = ['--hidden', '--glob', '!.git', '--no-messages'] as const;

export { rgPath };

/** Runs the bundled `rg` once. Host startup calls this, so a host that cannot search does not start. */
export function verifyRipgrep(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(rgPath, ['--version'], (err, stdout) => {
      if (err) {
        reject(
          new Error(
            `ripgrep (${rgPath}) cannot run: ${err.message}. Search needs it; reinstall the host.`,
          ),
        );
        return;
      }
      resolve(stdout.split('\n')[0] ?? '');
    });
  });
}

/** How many rg processes this host runs at once, across every search. */
const MAX_RG_PROCESSES = 4;
let running = 0;
const queued: (() => void)[] = [];

function nextSlot(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (running < MAX_RG_PROCESSES) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const turn = (): void => {
      signal.removeEventListener('abort', leave);
      running++;
      resolve(true);
    };
    const leave = (): void => {
      queued.splice(queued.indexOf(turn), 1);
      resolve(false);
    };
    queued.push(turn);
    signal.addEventListener('abort', leave, { once: true });
  });
}

/**
 * Runs `rg` in `cwd`, handing each chunk of output lines to `onLines`, once a process slot is free. Resolves with
 * rg's exit code, or null when `signal` stopped it first. Rejects when rg cannot start.
 */
export async function rgLines(
  args: readonly string[],
  cwd: string,
  onLines: (lines: string[]) => void,
  signal: AbortSignal,
): Promise<number | null> {
  if (!(await nextSlot(signal))) return null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(rgPath, args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], signal });
      const decoder = new StringDecoder('utf8');
      let pending = '';
      child.stdout.on('data', (buf: Buffer) => {
        const lines = (pending + decoder.write(buf)).split('\n');
        pending = lines.pop() ?? '';
        onLines(lines.filter(Boolean));
      });
      child.on('error', (err) => (signal.aborted ? resolve(null) : reject(err)));
      child.on('close', (code) => {
        if (signal.aborted) return resolve(null);
        pending += decoder.end();
        if (pending) onLines([pending]);
        resolve(code);
      });
    });
  } finally {
    running--;
    queued.shift()?.();
  }
}
