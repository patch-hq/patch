// Tell whether this Mac's host is answering (spec/12 § Host must never freeze).
//
// The host is a launchd service with its own life; the desktop app only sits
// beside it. When its control socket stops answering the window says so and
// offers Restart; nothing is restarted until the person clicks it.
// Runs in the main process: a hidden window's timers cannot be trusted.

import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Whether the host's control socket answers a ping within the deadline. */
export function hostAnswers(
  patchHome: string,
  socketPath = join(patchHome, 'host.sock'),
  timeoutMs = 5_000,
): Promise<boolean> {
  const key = readFileSync(join(patchHome, 'local.key'), 'utf8').trim();
  return new Promise((resolve) => {
    const req = request(
      {
        socketPath,
        path: '/internal/diag/link',
        headers: { authorization: `Bearer ${key}` },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode === 200));
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

/** Reports each change in whether the host answers, starting with the first check. */
export function watchHost(opts: {
  answers: () => Promise<boolean>;
  onChange: (responding: boolean) => void;
  onError: (e: Error) => void;
  intervalMs?: number;
}): () => void {
  let last: boolean | null = null;
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const ok = await opts.answers();
      if (ok !== last) {
        last = ok;
        opts.onChange(ok);
      }
    } catch (e) {
      opts.onError(e as Error);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 15_000);
  void tick();
  return () => clearInterval(timer);
}
