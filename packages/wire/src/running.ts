// How every surface words a chat's running list (`chat.running`): which items are live, what they are
// called, and how long they have gone.

import type { RunningItem } from './events.js';

export const KIND_WORD: Record<RunningItem['kind'], string> = {
  agent: 'Agent',
  watch: 'Task',
  process: 'Process',
};

const KIND_PLURAL: Record<RunningItem['kind'], [one: string, many: string]> = {
  agent: ['agent', 'agents'],
  watch: ['task', 'tasks'],
  process: ['process', 'processes'],
};

export const STATUS_LABEL: Record<RunningItem['status'], string> = {
  running: 'Running',
  'awaiting-permission': 'Awaiting permission',
  paused: 'Paused',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function isLive(item: RunningItem): boolean {
  return item.endedAt === undefined;
}

/** A span in its largest whole unit: `40s`, `7m`, `2h`. */
export function shortSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
}

/** A running duration as a stopwatch: `0:42`, `12:05`, `1:02:33`. */
export function formatStopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Time from `startedAt` to `now` as a clock: `12s`, `3m 04s`, `1h 02m`. */
export function formatRunElapsed(startedAt: number, now: number): string {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

/** How long an agent has been quiet: `active now`, `active 3m ago`. */
export function activeNote(quietMs: number): string {
  return quietMs < 5_000 ? 'active now' : `active ${shortSpan(quietMs)} ago`;
}

/** "3 agents, 2 tasks": the items counted by kind, in the order they first appear. */
export function countSummary(items: readonly RunningItem[]): string {
  const counts = new Map<RunningItem['kind'], number>();
  for (const i of items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  return [...counts].map(([kind, n]) => `${n} ${KIND_PLURAL[kind][n === 1 ? 0 : 1]}`).join(', ');
}

/** The shell command that tails a watch's output file. */
export function watchTailCommand(outputFile: string): string {
  return `tail -n 200 -f '${outputFile.replace(/'/g, `'\\''`)}'`;
}

/** When the current turn began: the latest user message that is not still queued. */
export function turnStartOf(
  timeline:
    | readonly { kind: string; role?: string; queued?: boolean; messageAt?: number }[]
    | undefined,
): number | undefined {
  if (timeline === undefined) return undefined;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind === 'message' && e.role === 'user' && e.queued !== true) return e.messageAt;
  }
  return undefined;
}
