// A job's fire budget: so many fires started an hour, counted over a rolling
// window. A fire counts when it arrives, and each arrival ends in one run row of
// the kinds below; a job's starts are read from its run log the first time it
// fires in a process (which is also how a restart remembers them) and kept after
// that, at most `budget` of them.

import { FIRE_BUDGET_WINDOW_MS } from '../edge/limits.js';
import { FIRE_BUDGET_REACHED } from './alerts.js';
import { JOB_LOG_MAX_LIMIT, type JobLogs } from './logs.js';
import { DEFAULT_FIRE_BUDGET, type Job } from './types.js';

/** The run rows that each stand for one fire that arrived; a fire writes one of them, and a retired slot timeout was a second row for a fire already counted. */
const STARTED = new Set(['ok', 'dispatch-error', 'gate-held', 'gate-error']);

export class FireBudget {
  /** When each job started its fires of the last hour (ms, oldest first). */
  private readonly starts = new Map<string, number[]>();

  constructor(
    private readonly logs: JobLogs,
    private readonly nowMs: () => number,
  ) {}

  /** Counts a fire about to start against its job. Null when it may, otherwise why it may not. */
  spend(job: Job): string | null {
    const now = this.nowMs();
    const budget = job.fireBudget ?? DEFAULT_FIRE_BUDGET;
    const starts = this.of(job.id, now);
    // Saving the job, which switching it back on does, starts its hour again.
    const since = Math.max(now - FIRE_BUDGET_WINDOW_MS, job.updatedAt);
    const stale = starts.findIndex((ts) => ts >= since);
    starts.splice(0, stale === -1 ? starts.length : stale);
    if (starts.length >= budget)
      return `${FIRE_BUDGET_REACHED}: the job started ${starts.length} fires in the last hour, its budget is ${budget}, and another arrived, so the job was switched off`;
    starts.push(now);
    return null;
  }

  private of(jobId: string, now: number): number[] {
    const known = this.starts.get(jobId);
    if (known) return known;
    // A job is tracked only while it has a start in the last hour.
    for (const [id, tracked] of this.starts) {
      if ((tracked.at(-1) ?? 0) < now - FIRE_BUDGET_WINDOW_MS) this.starts.delete(id);
    }
    const starts = this.logs
      .readRuns(jobId, JOB_LOG_MAX_LIMIT)
      .filter(
        (run) =>
          STARTED.has(run.status) &&
          run.late !== true &&
          // The refusal that switched the job off is a fire the count turned away.
          !run.error?.startsWith(FIRE_BUDGET_REACHED),
      )
      .map((run) => run.ts)
      .reverse();
    this.starts.set(jobId, starts);
    return starts;
  }
}
