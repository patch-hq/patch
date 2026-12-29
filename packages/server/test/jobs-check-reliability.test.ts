// A job's check (`gate`) kept honest: what happens when the job changes, the
// server restarts or the request cannot be sent while a check is running.
// spec/08 § Gate.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { JobGateTestResult } from '@patch/wire/jobs';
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

describe('a check in flight when the server restarts', () => {
  let rig: Rig;
  beforeEach(() => {
    rig = new Rig();
  });
  afterEach(() => rig.close());

  it.each(['webhook', 'follows', 'manual'] as const)(
    'a %s fire gets a gate-error row, and is never run',
    async (trigger) => {
      const job = rig.create();
      await rig.dispatcher().dispatch(job, {}, trigger);
      const [ask] = rig.execs();
      expect(rig.runs(job.id)).toEqual([]);
      // The server goes down and comes back.
      rig.dispatchers.pop()!.close();
      const again = rig.dispatcher();
      const [row] = rig.runs(job.id);
      expect(row?.status).toBe('gate-error');
      expect(row?.trigger).toBe(trigger);
      expect(row?.error).toContain('restarted');
      // The host's answer arrives afterwards: nothing waits for it, so nothing runs.
      await rig.answer(ask!.fireId, job.id, 0, 'go\n');
      await again.settled();
      expect(rig.spawns()).toBe(0);
      expect(rig.runs(job.id)).toHaveLength(1);
    },
  );

  it('says it once: a second restart finds nothing owed', async () => {
    const job = rig.create();
    await rig.dispatcher().dispatch(job, {}, 'webhook');
    rig.dispatchers.pop()!.close();
    rig.dispatcher();
    rig.dispatchers.pop()!.close();
    rig.dispatcher();
    expect(rig.runs(job.id)).toHaveLength(1);
  });

  it('a scheduled fire is not owed a row: the next tick asks again', async () => {
    const job = rig.create();
    await rig.dispatcher().dispatch(job, {}, 'cron');
    rig.dispatchers.pop()!.close();
    rig.dispatcher();
    expect(rig.runs(job.id)).toEqual([]);
  });

  it('an answered check is not owed a row', async () => {
    const job = rig.create();
    const d = rig.dispatcher();
    await d.dispatch(job, {}, 'webhook');
    const [ask] = rig.execs();
    await rig.answer(ask!.fireId, job.id, 1, 'not yet\n');
    d.close();
    rig.dispatchers.pop();
    rig.dispatcher();
    expect(rig.runs(job.id).map((r) => r.status)).toEqual(['gate-held']);
  });

  it('a job deleted in the meantime has no row to write, and leaves nothing behind', async () => {
    const job = rig.create();
    await rig.dispatcher().dispatch(job, {}, 'webhook');
    rig.dispatchers.pop()!.close();
    rig.jobs.delete(job.id);
    rig.dispatcher();
    expect(rig.runs(job.id)).toEqual([]);
    rig.dispatchers.pop()!.close();
    rig.create();
    rig.dispatcher();
    expect(existsSync(join(rig.dir, 'gates')) ? readdirSync(join(rig.dir, 'gates')) : []).toEqual(
      [],
    );
  });
});

describe('testing a check', () => {
  let rig: Rig;
  let d: JobDispatcher;
  const gate = { hostId: 'd1', folder: '/work', command: 'echo go' };
  beforeEach(() => {
    rig = new Rig();
    d = rig.dispatcher();
  });
  afterEach(() => rig.close());

  /** Ask a test and answer it with what the host would say. */
  const test = async (
    exitCode: number | null,
    stdout = '',
    extra: { stderr?: string; error?: string } = {},
  ): Promise<JobGateTestResult> => {
    const pending = d.testGate({ gate });
    const ask = rig.execs().at(-1);
    await rig.link.emit({
      type: 'job.exec_result',
      jobId: ask!.jobId,
      fireId: ask!.fireId,
      ok: exitCode === 0,
      exitCode,
      durationMs: 5,
      stdout,
      stderr: extra.stderr ?? '',
      ...(extra.error !== undefined ? { error: extra.error } : {}),
    });
    return pending;
  };

  it('exit 0 is run, and the output comes back', async () => {
    expect(await test(0, 'a\nb\n')).toEqual({ result: 'run', exitCode: 0, stdout: 'a\nb\n' });
  });

  it('exit 1 with a reason is skip', async () => {
    expect(await test(1, 'not due\n')).toEqual({
      result: 'skip',
      reason: 'not due',
      exitCode: 1,
      stdout: 'not due\n',
    });
  });

  it('exit 1 with nothing printed is broken, and says what to do', async () => {
    const r = await test(1, '', { stderr: 'curl: (7) refused' });
    expect(r.result).toBe('broken');
    expect(r.reason).toContain('without printing why');
    expect(r.reason).toContain('curl: (7) refused');
  });

  it('any other exit code, and a killed command, are broken', async () => {
    expect((await test(2, 'oops')).result).toBe('broken');
    const killed = await test(null, '', { error: 'timed out after 60000ms' });
    expect(killed).toMatchObject({
      result: 'broken',
      reason: 'timed out after 60000ms',
      exitCode: null,
    });
  });

  it('a host that is offline is broken, and nothing is sent', async () => {
    const r = await d.testGate({ gate: { ...gate, hostId: 'elsewhere' } });
    expect(r.result).toBe('broken');
    expect(r.reason).toContain('offline');
    expect(rig.execs()).toEqual([]);
  });

  it('a request that cannot be sent is broken at once', async () => {
    rig.link.reachable = false;
    expect((await d.testGate({ gate })).result).toBe('broken');
  });

  it('a host that never answers is broken when the time is up', async () => {
    const fast = rig.dispatcher({ ackTimeoutMs: 10 });
    const pending = fast.testGate({ gate: { ...gate, timeoutMs: 1000 } });
    const r = await pending;
    expect(r).toMatchObject({ result: 'broken', exitCode: null });
    expect(r.reason).toContain('did not answer');
  });

  it('records nothing and spends no fire budget', async () => {
    const job = rig.create({ fireBudget: 1 });
    for (let i = 0; i < 5; i++) await test(0, 'go');
    expect(rig.runs(job.id)).toEqual([]);
    expect(rig.jobs.get(job.id)?.enabled).toBe(true);
    // The one fire the job has is still its own.
    expect((await d.dispatch(rig.jobs.get(job.id)!, {}, 'webhook')).status).toBe('gating');
  });
});

describe('a scheduled job with a check that is at its limit', () => {
  let rig: Rig;
  let d: JobDispatcher;
  beforeEach(() => {
    rig = new Rig();
    d = rig.dispatcher();
  });
  afterEach(() => rig.close());

  /** Run one fire through its check and into the host, so it holds a slot. */
  const occupy = async (job: Job, payload: unknown = {}): Promise<void> => {
    await d.dispatch(job, payload, 'webhook');
    const ask = rig.execs().at(-1)!;
    await rig.answer(ask.fireId, job.id, 0, 'go\n');
    await d.settled();
  };

  it.each([
    ['concurrency', { concurrency: 1 }],
    ['queue mode', { queueing: { mode: 'queue', concurrency: 1 } }],
  ] as const)(
    'skips with a plain reason under %s: nothing asked, nothing queued',
    async (_n, limit) => {
      const job = rig.create(limit as Partial<Body>);
      await occupy(job);
      expect(rig.spawns()).toBe(1);
      const asked = rig.execs().length;
      for (const trigger of ['cron', 'recurrence'] as const) {
        expect((await d.dispatch(job, {}, trigger)).status).toBe('rejected');
      }
      expect(rig.execs()).toHaveLength(asked);
      expect(d.counts(job.id)).toEqual({ inFlight: 1, queued: 0 });
      const rows = rig.runs(job.id).filter((r) => r.status === 'gate-held');
      expect(rows).toHaveLength(2);
      expect(rows[0]?.action.output).toBe('Already running');
      expect(rig.runs(job.id).some((r) => r.status === 'queued')).toBe(false);
    },
  );

  it('asks the check as normal when there is room', async () => {
    const job = rig.create({ concurrency: 2 });
    await occupy(job);
    expect((await d.dispatch(job, {}, 'cron')).status).toBe('gating');
  });

  it.each(['webhook', 'follows', 'manual'] as const)(
    'a %s fire still asks the check and queues, exactly as before',
    async (trigger) => {
      const job = rig.create({ concurrency: 1 });
      await occupy(job);
      expect((await d.dispatch(job, {}, trigger)).status).toBe('gating');
      const ask = rig.execs().at(-1)!;
      await rig.answer(ask.fireId, job.id, 0, 'go\n');
      await d.settled();
      expect(d.counts(job.id)).toEqual({ inFlight: 1, queued: 1 });
    },
  );

  it('a scheduled job without a check queues as before', async () => {
    const job = rig.create({ concurrency: 1, gate: null } as Partial<Body>);
    await d.dispatch(job, {}, 'webhook');
    expect((await d.dispatch(job, {}, 'cron')).status).toBe('queued');
    expect(d.counts(job.id)).toEqual({ inFlight: 1, queued: 1 });
  });

  it('a keyed queue is limited per key: only the busy key is skipped', async () => {
    const job = rig.create({ queueing: { mode: 'queue', concurrency: 1, key: '{{task}}' } });
    await occupy(job, { task: 'a' });
    expect((await d.dispatch(job, { task: 'a' }, 'cron')).status).toBe('rejected');
    expect((await d.dispatch(job, { task: 'b' }, 'cron')).status).toBe('gating');
  });

  it('a key that needs the check’s own answer cannot be known, so the check is asked', async () => {
    const job = rig.create({ queueing: { mode: 'queue', concurrency: 1, key: '{{gate.stdout}}' } });
    await occupy(job);
    expect((await d.dispatch(job, {}, 'cron')).status).toBe('gating');
  });

  it('spends no fire budget on a skip', async () => {
    const job = rig.create({ concurrency: 1, fireBudget: 2 });
    await occupy(job);
    for (let i = 0; i < 10; i++) await d.dispatch(job, {}, 'cron');
    expect(rig.jobs.get(job.id)?.enabled).toBe(true);
  });
});

describe('the run window and the clock’s own fires', () => {
  let rig: Rig;
  let d: JobDispatcher;
  const window = { start: '09:00', end: '17:00', timezone: 'UTC' };
  beforeEach(() => {
    rig = new Rig();
    rig.now = Date.UTC(2026, 0, 5, 22); // a Monday night
    d = rig.dispatcher();
  });
  afterEach(() => rig.close());

  const noGate = { gate: null } as Partial<Body>;

  it.each(['cron', 'recurrence'] as const)(
    'a %s fire outside the window is skipped: not held, no row, no budget',
    async (trigger) => {
      const job = rig.create({ ...noGate, window, fireBudget: 1 });
      for (let i = 0; i < 20; i++) {
        expect((await d.dispatch(job, {}, trigger)).status).toBe('rejected');
      }
      expect(d.heldCount(job.id)).toBe(0);
      expect(rig.runs(job.id)).toEqual([]);
      expect(rig.spawns()).toBe(0);
      // The night did not use up the morning's budget.
      rig.now = Date.UTC(2026, 0, 6, 9, 30);
      expect((await d.dispatch(job, {}, trigger)).status).toBe('sent');
      expect(rig.jobs.get(job.id)?.enabled).toBe(true);
    },
  );

  it.each(['webhook', 'follows'] as const)(
    'a %s fire outside the window is still held',
    async (trigger) => {
      const job = rig.create({ ...noGate, window });
      expect((await d.dispatch(job, {}, trigger)).status).toBe('queued');
      expect(d.heldCount(job.id)).toBe(1);
      rig.now = Date.UTC(2026, 0, 6, 9, 0);
      expect(await d.releaseHeld()).toEqual({ released: 1 });
    },
  );

  it('a scheduled fire an older server was holding is dropped when released, not run', async () => {
    const job = rig.create({ ...noGate, window });
    // What an older server would have left behind.
    d.close();
    rig.dispatchers.pop();
    const { FireStore } = await import('../src/jobs/fire-store.js');
    const store = new FireStore(join(rig.dir, 'fires'), logger, [], () => undefined);
    store.add({
      id: 'old1',
      jobId: job.id,
      trigger: 'cron',
      createdAt: rig.now,
      state: 'held',
      payload: {},
    });
    const again = rig.dispatcher();
    expect(again.heldCount(job.id)).toBe(1);
    rig.now = Date.UTC(2026, 0, 6, 9, 0);
    expect(await again.releaseHeld()).toEqual({ released: 0 });
    expect(again.heldCount(job.id)).toBe(0);
    expect(rig.spawns()).toBe(0);
  });

  it('an end of 23:59 means to the end of the day, with days chosen', async () => {
    const job = rig.create({
      ...noGate,
      window: { start: '00:00', end: '23:59', days: [1, 2, 3, 4, 5], timezone: 'UTC' },
    });
    // The last minute of a Monday.
    rig.now = Date.UTC(2026, 0, 5, 23, 59, 30);
    expect((await d.dispatch(job, {}, 'cron')).status).toBe('sent');
    // Saturday is not a chosen day, whatever the time.
    rig.now = Date.UTC(2026, 0, 10, 12, 0);
    expect((await d.dispatch(job, {}, 'cron')).status).toBe('rejected');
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
