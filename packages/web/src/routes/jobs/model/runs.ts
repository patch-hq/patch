// How a job's run history is laid out on the runs tab: fires still in flight
// first, then history newest first, with turned-away fires (a filter
// rejection, a gate hold) kept out of the way behind a count. Pure, so the
// view is a function of what the server sent.

import type { api } from '../../../api/rest.js';

export type JobRun = Awaited<ReturnType<typeof api.jobRuns>>['runs'][number];
export type JobQueue = Awaited<ReturnType<typeof api.jobQueue>>;

export const RUNS_PAGE = 25;
/** The server clamps `/api/jobs/:id/runs` to this. */
export const RUNS_MAX = 200;

export interface LiveFire {
  chatId: string;
  state: 'running' | 'queued';
  /** When it started, or was queued. */
  at: number;
}

export interface RunsView {
  live: LiveFire[];
  /** What the history shows right now: newest first. */
  history: JobRun[];
  /** Fires turned away, in the history already when `showHeld` is on. */
  heldCount: number;
  /** The word for them: a check that turned a fire away is "skipped", a filter rejection "rejected". */
  heldWord: 'skipped' | 'rejected';
  /** Asking for more could return more. */
  hasMore: boolean;
}

/**
 * Turned away by the job's own rules, which on a busy webhook is nearly every
 * fire. A filter or gate that THREW is not here: that is a fault to see.
 */
export function isHeldRun(status: JobRun['status']): boolean {
  return status === 'filter-rejected' || status === 'gate-held';
}

export function nextLimit(limit: number): number {
  return Math.min(limit + RUNS_PAGE, RUNS_MAX);
}

export function shapeRuns(
  runs: readonly JobRun[],
  queue: JobQueue | undefined,
  opts: { limit: number; showHeld: boolean },
): RunsView {
  const live: LiveFire[] = [
    ...(queue?.inFlight ?? []).map((f) => ({
      chatId: f.chatId,
      state: 'running' as const,
      at: f.startedAt,
    })),
    ...(queue?.queued ?? []).map((f) => ({
      chatId: f.chatId,
      state: 'queued' as const,
      at: f.queuedAt,
    })),
  ];
  // A fire in flight is also in the log; show it once, as running.
  const liveChats = new Set(live.map((f) => f.chatId));
  const past = runs.filter(
    (r) => r.action?.chatId === undefined || !liveChats.has(r.action.chatId),
  );
  const held = past.filter((r) => isHeldRun(r.status));
  return {
    live,
    history: opts.showHeld ? past : past.filter((r) => !isHeldRun(r.status)),
    heldCount: held.length,
    heldWord: held.some((r) => r.status === 'gate-held') ? 'skipped' : 'rejected',
    hasMore: runs.length >= opts.limit && opts.limit < RUNS_MAX,
  };
}
