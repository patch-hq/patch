import { describe, expect, it } from 'vitest';
import {
  RUNS_MAX,
  RUNS_PAGE,
  nextLimit,
  shapeRuns,
  type JobQueue,
  type JobRun,
} from '../model/runs.js';

const run = (ts: number, status: JobRun['status'], chatId?: string): JobRun => ({
  ts,
  jobId: 'j',
  status,
  trigger: 'cron',
  ...(chatId ? { action: { type: 'spawn', chatId } } : {}),
});
const opts = { limit: 25, showHeld: false };

describe('shapeRuns', () => {
  it('hides turned-away fires behind a count, and shows them on request', () => {
    const runs = [
      run(5, 'ok'),
      run(4, 'filter-rejected'),
      run(3, 'filter-rejected'),
      run(2, 'filter-error'),
    ];
    const view = shapeRuns(runs, undefined, opts);
    expect(view.history.map((r) => r.ts)).toEqual([5, 2]);
    expect(view.heldCount).toBe(2);
    expect(view.heldWord).toBe('rejected');
    expect(shapeRuns(runs, undefined, { ...opts, showHeld: true }).history).toHaveLength(4);
  });

  it('says "skipped" once a check has turned a fire away', () => {
    expect(shapeRuns([run(1, 'gate-held')], undefined, opts).heldWord).toBe('skipped');
  });

  it('lists running and queued fires first and does not repeat them in history', () => {
    const queue: JobQueue = {
      concurrency: 1,
      inFlight: [
        {
          chatId: 'c1',
          localId: 'l',
          startedAt: 10,
          trigger: 'cron',
          actionType: 'spawn',
          hostId: 'h',
        },
      ],
      queued: [
        {
          fireId: 'f',
          queuedAt: 11,
          chatId: 'c2',
          trigger: 'cron',
          actionType: 'spawn',
          hostId: 'h',
        },
      ],
    };
    const view = shapeRuns([run(9, 'ok', 'c1'), run(8, 'ok', 'c0')], queue, opts);
    expect(view.live.map((f) => [f.chatId, f.state])).toEqual([
      ['c1', 'running'],
      ['c2', 'queued'],
    ]);
    expect(view.history.map((r) => r.ts)).toEqual([8]);
  });

  it('offers more only while a full page came back and the ceiling is not reached', () => {
    const runs = Array.from({ length: 25 }, (_, i) => run(i, 'ok'));
    expect(shapeRuns(runs, undefined, opts).hasMore).toBe(true);
    expect(shapeRuns(runs.slice(1), undefined, opts).hasMore).toBe(false);
    expect(shapeRuns(runs, undefined, { ...opts, limit: RUNS_MAX }).hasMore).toBe(false);
  });

  it('handles the largest page the server returns quickly', () => {
    const runs = Array.from({ length: RUNS_MAX }, (_, i) =>
      run(i, i % 3 ? 'filter-rejected' : 'ok'),
    );
    const t = performance.now();
    shapeRuns(runs, undefined, { limit: RUNS_MAX, showHeld: false });
    expect(performance.now() - t).toBeLessThan(50);
  });
});

describe('nextLimit', () => {
  it('grows by a page up to the ceiling', () => {
    expect(nextLimit(RUNS_PAGE)).toBe(RUNS_PAGE * 2);
    expect(nextLimit(RUNS_MAX - 1)).toBe(RUNS_MAX);
  });
});
