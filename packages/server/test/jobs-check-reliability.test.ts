// A job's check (`gate`) kept honest: what happens when the job changes, the
// server restarts or the request cannot be sent while a check is running.
// spec/08 § Gate.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobStore } from '../src/jobs/store.js';
import type { Job } from '../src/jobs/types.js';

const logger = pino({ level: 'silent' });

type Body = Parameters<JobStore['create']>[0];

const body = (extra: Partial<Body> = {}): Body =>
  ({
    name: 'Watcher',
    trigger: { type: 'cron', expression: '*/15 * * * *', timezone: 'UTC' },
    gate: { hostId: 'd1', folder: '/work', command: 'echo go' },
    action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' },
    ...extra,
  }) as Body;

export class Rig {
  dir = mkdtempSync(join(tmpdir(), 'patch-check-'));
  now = Date.UTC(2026, 0, 5, 12);
  link = new InProcessHostLink();
  jobs = new JobStore({ dataDir: this.dir, logger, watch: false, nowMs: () => this.now });
  logs = new JobLogs(this.dir);
  private n = 0;
  dispatchers: JobDispatcher[] = [];

  dispatcher(extra: Partial<ConstructorParameters<typeof JobDispatcher>[0]> = {}): JobDispatcher {
    const d = new JobDispatcher({
      dataDir: this.dir,
      logs: this.logs,
      hostLink: this.link,
      logger,
      jobs: this.jobs,
      timeZone: () => 'UTC',
      nowMs: () => this.now,
      idGenerator: () => `id${++this.n}`,
      ...extra,
    });
    this.dispatchers.push(d);
    return d;
  }

  create(extra: Partial<Body> = {}): Job {
    return this.jobs.create(body(extra));
  }

  runs(jobId: string): Array<Record<string, any>> {
    const path = join(this.dir, 'runs', `${jobId}.jsonl`);
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as Record<string, any>);
  }

  /** The commands asked of hosts, oldest first. */
  execs(): Array<{ fireId: string; jobId: string }> {
    return this.link.sent.flatMap((s) =>
      s.event.type === 'job.exec_request' ? [{ fireId: s.event.fireId, jobId: s.event.jobId }] : [],
    );
  }

  spawns(): number {
    return this.link.sent.filter((s) => s.event.type === 'chat.spawn_request').length;
  }

  async answer(fireId: string, jobId: string, exitCode: number | null, stdout = ''): Promise<void> {
    await this.link.emit({
      type: 'job.exec_result',
      jobId,
      fireId,
      ok: exitCode === 0,
      exitCode,
      durationMs: 5,
      stdout,
      stderr: '',
      ...(exitCode === 0 ? {} : { error: `command exited ${String(exitCode)}` }),
    });
  }

  close(): void {
    for (const d of this.dispatchers) d.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

describe('a check that cannot be asked', () => {
  let rig: Rig;
  beforeEach(() => {
    rig = new Rig();
  });
  afterEach(() => rig.close());

  it('fails at once when the request cannot be sent, and leaves nothing waiting', async () => {
    const job = rig.create();
    const d = rig.dispatcher();
    rig.link.reachable = false;
    const result = await d.dispatch(job, {}, 'webhook');
    expect(result.status).toBe('rejected');
    const [row] = rig.runs(job.id);
    expect(row?.status).toBe('gate-error');
    expect(row?.error).toContain('could not be sent');
    expect(row?.trigger).toBe('webhook');
    // Nothing is left to time out later and write a second row.
    rig.now += 10 * 60_000;
    await d.settled();
    expect(rig.runs(job.id)).toHaveLength(1);
  });
});

describe('a job that changes while its check is running', () => {
  let rig: Rig;
  let d: JobDispatcher;
  beforeEach(() => {
    rig = new Rig();
    d = rig.dispatcher();
  });
  afterEach(() => rig.close());

  /** Fire the job's check, change the job, then let the check pass. */
  const passAfter = async (
    job: Job,
    change: () => void,
    trigger: 'webhook' | 'manual' = 'webhook',
  ): Promise<void> => {
    await d.dispatch(job, {}, trigger);
    const [ask] = rig.execs();
    expect(ask).toBeDefined();
    change();
    await rig.answer(ask!.fireId, job.id, 0, 'go\n');
    await d.settled();
  };

  it('starts as normal when nothing changed', async () => {
    const job = rig.create();
    await passAfter(job, () => undefined);
    expect(rig.spawns()).toBe(1);
  });

  it('does not start a job deleted meanwhile, and writes no row for it', async () => {
    const job = rig.create();
    await passAfter(job, () => void rig.jobs.delete(job.id));
    expect(rig.spawns()).toBe(0);
    expect(rig.runs(job.id)).toEqual([]);
  });

  it.each([
    ['switched off', (j: Job, r: Rig) => r.jobs.disable(j.id)],
    ['archived', (j: Job, r: Rig) => r.jobs.patch(j.id, { archived: true })],
  ])('does not start a job %s meanwhile, and says why', async (word, change) => {
    const job = rig.create();
    await passAfter(job, () => void change(job, rig));
    expect(rig.spawns()).toBe(0);
    const [row] = rig.runs(job.id);
    expect(row?.status).toBe('gate-held');
    expect(row?.trigger).toBe('webhook');
    expect(row?.action.output).toContain(word);
  });

  it('does not start a job whose action was edited meanwhile', async () => {
    const job = rig.create();
    await passAfter(
      job,
      () =>
        void rig.jobs.patch(job.id, {
          action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'something else' },
        }),
    );
    expect(rig.spawns()).toBe(0);
    const [row] = rig.runs(job.id);
    expect(row?.status).toBe('gate-held');
    expect(row?.action.output).toContain('edited');
  });

  it('does not start a job whose check was edited meanwhile', async () => {
    const job = rig.create();
    await passAfter(
      job,
      () =>
        void rig.jobs.patch(job.id, {
          gate: { hostId: 'd1', folder: '/work', command: 'echo other' },
        }),
    );
    expect(rig.spawns()).toBe(0);
  });

  it('still starts when only what does not change the run was edited', async () => {
    const job = rig.create({ concurrency: 3 });
    await passAfter(
      job,
      () =>
        void rig.jobs.patch(job.id, {
          concurrency: 5,
          trigger: { type: 'cron', expression: '*/15 * * * *', timezone: 'Europe/London' },
        }),
    );
    expect(rig.spawns()).toBe(1);
  });

  it('a manual run keeps its snapshot: a draft runs although the saved job differs', async () => {
    const job = rig.create();
    const draft = rig.jobs.preview(job.id, {
      action: { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'draft prompt' },
    });
    await d.dispatch(draft, {}, 'manual');
    const [ask] = rig.execs();
    rig.jobs.patch(job.id, { enabled: false });
    await rig.answer(ask!.fireId, job.id, 0, 'go\n');
    await d.settled();
    expect(rig.spawns()).toBe(1);
  });
});

describe('a check that passes and then fails to start the fire', () => {
  let rig: Rig;
  beforeEach(() => {
    rig = new Rig();
  });
  afterEach(() => rig.close());

  it('leaves a failed run row rather than silence', async () => {
    const job = rig.create();
    const d = rig.dispatcher();
    await d.dispatch(job, { n: 1 }, 'webhook');
    const [ask] = rig.execs();
    rig.link.send = () => {
      throw new Error('the link fell over');
    };
    await rig.answer(ask!.fireId, job.id, 0, 'go\n');
    await d.settled();
    await new Promise((r) => setTimeout(r, 0));
    const [row] = rig.runs(job.id);
    expect(row?.status).toBe('dispatch-error');
    expect(row?.error).toContain('the link fell over');
    expect(row?.trigger).toBe('webhook');
  });
});
