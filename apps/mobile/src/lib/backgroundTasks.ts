// Background tasks — the chat's `patch_watch` tasks, for the mobile
// chat status (spec/14 § Main chat panel — Background task bar;
// background-task reliability overhaul part 3 — mirrors
// packages/web/src/lib/backgroundTasks.ts, minus `watchTailCommand`: mobile
// has no interactive terminal to tail output into.

import type { WatchTaskRow } from '@patch/wire';

export type { WatchTaskRow };

/**
 * A running task's elapsed time as a short clock string — `12s`, `3m 04s`,
 * `1h 02m`. Ticks locally off `startedAt`; no poll needed for this alone.
 */
export function formatElapsed(startedAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

/** When the current turn began: the latest user message that is not still queued. */
export function turnStartOf(
  timeline:
    | readonly {
        kind: string;
        role?: string;
        queued?: boolean;
        messageAt?: number;
        at: number;
      }[]
    | undefined,
): number | undefined {
  if (timeline === undefined) return undefined;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'user' && e.queued !== true) return e.messageAt ?? e.at;
  }
  return undefined;
}

/** Single-quote a path for a POSIX shell, escaping any single quote it contains. */
function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** The shell command that live-tails a watch task's own output file. */
export function watchTailCommand(outputFile: string): string {
  return `tail -n 200 -f ${shellQuote(outputFile)}`;
}
