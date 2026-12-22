// Fires that arrived outside their job's run window. They are parked in the fire
// store and looked at once a minute, for as long as any are held, since the clock
// is the one thing they wait on.

import type { Logger } from 'pino';
import type { Deadlines } from './deadlines.js';
import type { FireStore } from './fire-store.js';
import type { Outcomes, RunTrigger } from './outcomes.js';
import { heldByWindow } from './rules.js';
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
   */
  async release(): Promise<{ released: number }> {
    const { store, logger, outcomes } = this.o;
    let released = 0;
    for (const jobId of store.held.keys() as string[]) {
      for (const [id] of store.held.take(jobId)) {
        const f = store.get(id);
        if (f?.state !== 'held') continue;
        if (!this.o.jobs) throw new Error('run windows need the dispatcher to be given `jobs`');
        const job = this.o.jobs.get(jobId);
        if (!job || !jobFires(job)) {
          logger.error(
            { jobId, fireId: id },
            'jobs: job deleted, disabled or archived while a fire was held, dropped it',
          );
          store.remove(f);
          continue;
        }
        if (heldByWindow(job, f.trigger, this.o.nowMs())) continue;
        if (!store.remove(f)) continue;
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
