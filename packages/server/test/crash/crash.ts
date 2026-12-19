import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./child.ts', import.meta.url));

export interface Run {
  /** What the child said was acknowledged, in order. */
  acks: number[];
  signal: NodeJS.Signals | null;
}

/**
 * Runs `mode` in a child on `accountDir` and kills it without warning: after `killAfterAcks` acknowledgements,
 * or at once if it kills itself at a step. Resolves when it is dead.
 */
export function crash(
  mode: string,
  accountDir: string,
  opts: { killAfterAcks?: number; arg?: string } = {},
): Promise<Run> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', CHILD, mode, accountDir, ...(opts.arg ? [opts.arg] : [])],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PATCH_DB_READERS: '1' } },
  );
  const acks: number[] = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    acks.push(Number(line.split(' ')[1]));
    if (opts.killAfterAcks !== undefined && acks.length === opts.killAfterAcks)
      child.kill('SIGKILL');
  });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (signal === null) reject(new Error(`child exited ${code} instead of being killed`));
      else resolve({ acks, signal });
    });
  });
}
