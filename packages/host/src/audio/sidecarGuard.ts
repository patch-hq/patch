// Lifetime helpers for the Python sidecars (whisper, kokoro) the host spawns.
//
// A sidecar listens on a Unix socket in the host's private run folder. It is spawned with a pipe
// on its stdin and exits when that pipe closes, so one never outlives its host, however the host
// went; the host also kills its children when it exits.

import type { ChildProcess } from 'node:child_process';
import { connect } from 'node:net';

const tracked = new Set<ChildProcess>();
let hooked = false;

/** Kill `proc` when the host process exits, so it can never be orphaned. */
export function killOnHostExit(proc: ChildProcess): void {
  tracked.add(proc);
  proc.once('exit', () => tracked.delete(proc));
  if (hooked) return;
  hooked = true;
  process.on('exit', () => {
    for (const p of tracked) if (!p.killed) p.kill('SIGKILL');
  });
}

/** Keep the last lines of a child's output so an exit can say why. */
export function tailOutput(proc: ChildProcess): () => string {
  let last = '';
  const tail = (buf: Buffer): void => {
    last = (last + buf.toString()).split('\n').slice(-8).join('\n');
  };
  proc.stdout?.on('data', tail);
  proc.stderr?.on('data', tail);
  return () => last.slice(-1200);
}

/** How long a freshly spawned sidecar has to start listening before it is called broken. */
export const SIDECAR_START_MS = 60_000;

/**
 * Resolve once the sidecar `proc` is listening on the socket at `socketPath`; reject, naming
 * why, the moment it fails to spawn or exits first, or when it has not listened
 * within `deadlineMs` (it is killed then). A request made before the sidecar is
 * up would otherwise wait on a reconnect loop for ever, with the reason only in
 * the host log, and a call would sit silent.
 */
export function waitForSidecar(args: {
  proc: ChildProcess;
  socketPath: string;
  name: string;
  lastOutput: () => string;
  deadlineMs?: number;
}): Promise<void> {
  const { proc, socketPath, name, lastOutput } = args;
  const deadlineMs = args.deadlineMs ?? SIDECAR_START_MS;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const finish = (err?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(poll);
      clearTimeout(deadline);
      proc.off('error', onError);
      proc.off('exit', onExit);
      if (err) reject(err);
      else resolve();
    };
    const tail = (): string => (lastOutput() === '' ? '' : `: ${lastOutput()}`);
    const onError = (e: Error): void => finish(new Error(`${name} could not start: ${e.message}`));
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void =>
      finish(
        new Error(
          `${name} exited before it was ready (${signal ?? `code ${String(code)}`})${tail()}`,
        ),
      );
    const deadline = setTimeout(() => {
      if (!proc.killed) proc.kill('SIGKILL');
      finish(new Error(`${name} did not start listening within ${deadlineMs / 1000}s${tail()}`));
    }, deadlineMs);
    proc.once('error', onError);
    proc.once('exit', onExit);
    const probe = (): void => {
      if (settled) return;
      const sock = connect(socketPath);
      sock.once('connect', () => {
        sock.destroy();
        finish();
      });
      sock.once('error', () => {
        sock.destroy();
        poll = setTimeout(probe, 200);
      });
    };
    probe();
  });
}
