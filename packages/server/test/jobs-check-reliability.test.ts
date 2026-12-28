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
