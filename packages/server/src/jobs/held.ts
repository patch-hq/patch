// Fires that arrived outside their job's run window. They are parked in the fire
// store and looked at once a minute, for as long as any are held, since the clock
// is the one thing they wait on.

import type { Logger } from 'pino';
import type { Deadlines } from './deadlines.js';
import type { FireStore } from './fire-store.js';
import type { Outcomes, RunTrigger } from './outcomes.js';
import { heldByWindow, scheduledTrigger } from './rules.js';
import { jobFires, type Job, type JobsInterface } from './types.js';
import type { DispatchResult } from './dispatch-types.js';

const CHECK_MS = 60_000;
const KEY = 'window';

export interface HeldFiresOptions {
  store: FireStore;
  deadlines: Deadlines;
  outcomes: Outcomes;
  logger: Logger;
  jobs: Pick<JobsInterface, 'get'> | undefined;
  nowMs: () => number;
  newId: () => string;
  dispatch: (job: Job, payload: unknown, trigger: RunTrigger) => Promise<DispatchResult>;
}

export class HeldFires {
  constructor(private readonly o: HeldFiresOptions) {}

  /** Parks a fire. It survives a restart. */
  hold(job: Job, payload: unknown, trigger: RunTrigger): DispatchResult {
    const id = this.o.newId();
    const ts = this.o.nowMs();
    this.o.store.add({ id, jobId: job.id, trigger, createdAt: ts, state: 'held', payload });
    this.o.outcomes.heldByWindow(job, payload, trigger, ts);
    this.o.logger.info(
      { jobId: job.id, fireId: id, window: job.window },
      'jobs: outside the run window, held the fire',
    );
    this.arm();
    return { status: 'queued', id };
  }

  count(jobId: string): number {
    return this.o.store.held.size(jobId);
  }

  arm(): void {
    const { store, deadlines } = this.o;
    if (store.held.keys().length === 0) deadlines.clear(KEY);
    else if (!deadlines.has(KEY)) deadlines.set(KEY, this.o.nowMs() + CHECK_MS);
  }

  /**
   * Dispatches every held fire whose job's window is now open (or gone), oldest
   * first. A fire whose job was deleted or disabled while it waited is dropped.
   * A job is looked at once: the fires of one still closed are not read.
   */
  async release(): Promise<{ released: number }> {
    const { store, logger, outcomes } = this.o;
    let released = 0;
    for (const jobId of store.held.keys() as string[]) {
      if (!this.o.jobs) throw new Error('run windows need the dispatcher to be given `jobs`');
      const found = this.o.jobs.get(jobId);
      const job = found && jobFires(found) ? found : null;
      // Only a manual run is let through a closed window, and a manual run is never held.
      if (job && heldByWindow(job, 'cron', this.o.nowMs())) continue;
      for (const [id] of store.held.take(jobId)) {
        const f = store.get(id);
        if (f?.state !== 'held') continue;
        if (!job) {
          logger.error(
            { jobId, fireId: id },
            'jobs: job deleted, disabled or archived while a fire was held, dropped it',
          );
          store.remove(f);
          continue;
        }
        if (!store.remove(f)) continue;
        // Kept by an older server: a scheduled fire is skipped outside the window, and the next tick comes anyway.
        if (scheduledTrigger(f.trigger)) {
          logger.info(
            { jobId, fireId: id },
            'jobs: dropped a scheduled fire held by an older server',
          );
          continue;
        }
        try {
          await this.o.dispatch(job, f.payload, f.trigger);
        } catch (err) {
          // Nothing above the timer that calls this can catch a throw: say what
          // became of the fire in the run log, as cron does.
          outcomes.failed(job.id, f.trigger, (err as Error).message, f.payload);
          continue;
        }
        released += 1;
      }
    }
    this.arm();
    return { released };
  }
}
