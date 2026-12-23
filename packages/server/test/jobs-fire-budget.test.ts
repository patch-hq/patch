// Fire budget (spec/08 § Fire budget): a job may start so many fires an hour;
// the one past that switches the job off and says so where a failing job does.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobAlerts } from '../src/jobs/alerts.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobStore } from '../src/jobs/store.js';
import { DEFAULT_FIRE_BUDGET, type Job } from '../src/jobs/types.js';

const logger = pino({ level: 'silent' });
const MINUTE = 60_000;

describe('fire budget', () => {
  let dir: string;
  let now: number;
  let announced: string[];
  let jobs: JobStore;
  let alerts: JobAlerts;
  let logs: JobLogs;
  let dispatchers: JobDispatcher[];

  const dispatcher = (): JobDispatcher => {
    const d = new JobDispatcher({
      dataDir: dir,
      logs,
      hostLink: new InProcessHostLink(),
      logger,
      jobs,
      timeZone: () => 'UTC',
      nowMs: () => now,
    });
    dispatchers.push(d);
    return d;
  };
  const create = (extra: { fireBudget?: number } = {}): Job =>
    jobs.create({
      name: 'Flood',
      trigger: {
        type: 'recurrence',
        rrule: 'FREQ=SECONDLY',
        timezone: 'UTC',
        line: 'every second',
      },
      action: { type: 'script', hostId: 'd1', folder: '/work', command: 'true' },
      ...extra,
    } as Parameters<JobStore['create']>[0]);
  /** Fire `count` times, a second apart, as the trigger would: only while the job fires. */
  const fire = async (d: JobDispatcher, id: string, count: number): Promise<string[]> => {
    const statuses: string[] = [];
    for (let i = 0; i < count; i++) {
      now += 1000;
      const job = jobs.get(id) as Job;
      statuses.push((await d.dispatch(job, { n: i }, 'recurrence')).status);
    }
    return statuses;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-budget-'));
    now = Date.UTC(2026, 0, 1, 12);
    announced = [];
    dispatchers = [];
    jobs = new JobStore({ dataDir: dir, logger, watch: false, nowMs: () => now });
    alerts = new JobAlerts(dir, (id) => jobs.get(id)?.name ?? null, logger);
    logs = new JobLogs(dir, {
      onRun: (entry) => {
        if (alerts.onRun(entry)) announced.push(entry.error ?? '');
      },
    });
  });
  afterEach(async () => {
    for (const d of dispatchers) d.close();
    await jobs.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the 121st fire in an hour switches the job off, with a reason, and announces it once', async () => {
    const job = create();
    const d = dispatcher();
    const within = await fire(d, job.id, DEFAULT_FIRE_BUDGET);
    expect(within).not.toContain('rejected');
    expect(jobs.get(job.id)?.enabled).toBe(true);
    expect(announced).toEqual([]);

    expect(await fire(d, job.id, 1)).toEqual(['rejected']);
    expect(jobs.get(job.id)?.enabled).toBe(false);
    const row = logs.readRuns(job.id, 1)[0];
    expect(row?.status).toBe('dispatch-error');
    expect(row?.error).toMatch(/^fire budget reached: the job started 120 fires in the last hour/);
    expect(announced).toHaveLength(1);
    const alert = alerts.list()[0];
    expect(alert?.jobId).toBe(job.id);
    expect(alert?.reason).toMatch(/its budget is 120/);
    expect(alert?.fix).toMatch(/fireBudget/);

    // A fire already on its way in when the job went off is refused too, and announced no further.
    now += 1000;
    expect((await d.dispatch(job, {}, 'recurrence')).status).toBe('rejected');
    expect(announced).toHaveLength(1);
  });

  it('counts a rolling hour: fires spread wider than the budget allows never trip it', async () => {
    const job = create({ fireBudget: 2 });
    const d = dispatcher();
    for (let i = 0; i < 10; i++) {
      now += 31 * MINUTE;
      expect((await d.dispatch(jobs.get(job.id) as Job, {}, 'recurrence')).status).not.toBe(
        'rejected',
      );
    }
    expect(jobs.get(job.id)?.enabled).toBe(true);
  });

  it('holds a job to its own budget, and switching it on again starts its hour afresh', async () => {
    const job = create({ fireBudget: 3 });
    const d = dispatcher();
    expect(await fire(d, job.id, 4)).toEqual(['sent', 'sent', 'sent', 'rejected']);
    expect(jobs.get(job.id)?.enabled).toBe(false);
    expect(logs.readRuns(job.id, 1)[0]?.error).toMatch(/its budget is 3/);

    now += 1000;
    jobs.patch(job.id, { enabled: true, fireBudget: 5 });
    expect(await fire(d, job.id, 6)).toEqual(['sent', 'sent', 'sent', 'sent', 'sent', 'rejected']);
  });

  it('remembers the fires of the last hour across a restart, from the run log', async () => {
    const job = create({ fireBudget: 3 });
    // What three fires that ran leave behind.
    for (let i = 0; i < 3; i++) {
      now += 1000;
      logs.appendRun({ ts: now, jobId: job.id, status: 'ok', trigger: 'recurrence' });
    }
    expect(await fire(dispatcher(), job.id, 1)).toEqual(['rejected']);
    expect(jobs.get(job.id)?.enabled).toBe(false);
  });

  it('counts a fire once on a restart, as it did when it arrived: a slot timeout or a refusal is not another fire', async () => {
    const job = create({ fireBudget: 3 });
    for (let i = 0; i < 2; i++) {
      now += 1000;
      logs.appendRun({ ts: now, jobId: job.id, status: 'ok', trigger: 'recurrence' });
      logs.appendRun({ ts: now, jobId: job.id, status: 'slot-timeout', trigger: 'recurrence' });
    }
    logs.appendRun({
      ts: now,
      jobId: job.id,
      status: 'dispatch-error',
      trigger: 'recurrence',
      error: 'fire budget reached: earlier',
    });
    expect(await fire(dispatcher(), job.id, 1)).toEqual(['sent']);
    expect(jobs.get(job.id)?.enabled).toBe(true);
  });
});
