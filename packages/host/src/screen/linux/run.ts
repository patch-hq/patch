import { execFile } from 'node:child_process';
import { RunError, type Run, type RunResult } from './types.js';

const MAX_BUFFER = 256 * 1024 * 1024;

/** The real `Run`: execFile with an argument array, so nothing is ever parsed by a shell. */
export function createRun(baseEnv: NodeJS.ProcessEnv): Run {
  return (cmd, args, opts = {}) =>
    new Promise<RunResult>((resolve, reject) => {
      const child = execFile(
        cmd,
        args,
        {
          env: { ...baseEnv, ...opts.env },
          encoding: 'buffer',
          maxBuffer: MAX_BUFFER,
          timeout: opts.okOnTimeout ? 0 : (opts.timeoutMs ?? 30_000),
        },
        (err, stdout, stderr) => {
          if (timer) clearTimeout(timer);
          if (settled) return;
          settled = true;
          const stderrText = stderr.toString('utf8');
          if (err) {
            const code = (err as NodeJS.ErrnoException).code;
            reject(
              new RunError(
                cmd,
                typeof code === 'string' ? code : ((err as { code?: number }).code ?? null),
                stderrText,
              ),
            );
            return;
          }
          resolve({ stdout: stdout.toString('utf8'), stdoutBytes: stdout, stderr: stderrText });
        },
      );
      if (opts.stdin) {
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(opts.stdin);
      }
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      if (opts.okOnTimeout) {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          // Still running: a program that stays up after launching something. Leave it be.
          child.unref();
          child.stdout?.destroy();
          child.stderr?.destroy();
          resolve({ stdout: '', stdoutBytes: Buffer.alloc(0), stderr: '' });
        }, opts.timeoutMs ?? 10_000);
      }
    });
}
