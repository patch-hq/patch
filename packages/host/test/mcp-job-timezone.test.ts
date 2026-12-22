// spec/08 § Cron via the agent-facing surface: an agent writing a job with
// the jobs API must be able to say WHICH ZONE its cron runs in, or every
// agent-authored schedule is silently UTC and a 9am job fires at 10am in BST.
//
// The trigger arrives as an opaque object (the MCP tool schema takes it
// `unknown` and lets the wire schema be the one gate), so what these tests pin
// is that the zone survives the whole path — MCP client → host UDS →
// JobCreateBody → store — and that an unresolvable one is refused with a
// message naming it rather than being demoted to UTC.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const LOCAL_KEY = 'test-local-key';
const silent = pino({ level: 'silent' });

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/work', skill: 'brief' } as const;

interface StoredJob {
  id: string;
  trigger: { type: string; expression: string; timezone?: string };
}

describe('patch_job_create / patch_job_update carry a cron timezone', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-tz-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-mcp-tz-folder-'));
  mkdirSync(folder, { recursive: true });
  const sdk = createMockSdkBackend();
  const metaStore = createMetaStore(home);
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
  });
  const jobs = new MemoryJobsStore();
  const socketPath = join(home, 'host.sock');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;

  beforeAll(async () => {
    app = await buildControl(testControlDeps({ localKey: LOCAL_KEY, daemon, jobs }));
    await app.listen({ path: socketPath });
  });

  afterAll(async () => {
    await app?.close();
  });

  const AUTH = { authorization: `Bearer ${LOCAL_KEY}` };
  /** Hit the jobs endpoints the CLI uses (`patch jobs create/update/list`). */
  async function call(name: string, args: Record<string, unknown>): Promise<Record<string, never>> {
    const { jobId, ...body } = args;
    const res =
      name === 'patch_job_create'
        ? await app.inject({ method: 'POST', url: '/internal/jobs', headers: AUTH, payload: body })
        : name === 'patch_job_update'
          ? await app.inject({
              method: 'PATCH',
              url: `/internal/jobs/${jobId as string}`,
              headers: AUTH,
              payload: body,
            })
          : await app.inject({ method: 'GET', url: '/internal/jobs', headers: AUTH });
    return res.json() as Record<string, never>;
  }

  it('creates a zoned cron job and stores the zone verbatim', async () => {
    const out = (await call('patch_job_create', {
      name: 'daily email update',
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Europe/London' },
      action: ACTION,
    })) as unknown as { jobId: string; job: StoredJob };
    expect(out.job.trigger).toEqual({
      type: 'cron',
      expression: '0 9 * * *',
      timezone: 'Europe/London',
    });
    // And it reads back the same way through patch_job_list.
    const listed = (await call('patch_job_list', {})) as unknown as { jobs: StoredJob[] };
    expect(listed.jobs.find((j) => j.id === out.jobId)?.trigger.timezone).toBe('Europe/London');
  });

  it('a trigger with no zone stays zone-less — nothing backfills it', async () => {
    const out = (await call('patch_job_create', {
      name: 'legacy',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: ACTION,
    })) as unknown as { job: StoredJob };
    expect(out.job.trigger).toEqual({ type: 'cron', expression: '0 9 * * *' });
    expect('timezone' in out.job.trigger).toBe(false);
  });

  it('patch_job_update replaces the trigger wholesale, zone included', async () => {
    const created = (await call('patch_job_create', {
      name: 'to be rezoned',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: ACTION,
    })) as unknown as { jobId: string };
    const updated = (await call('patch_job_update', {
      jobId: created.jobId,
      trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York' },
    })) as unknown as { job: StoredJob };
    expect(updated.job.trigger).toEqual({
      type: 'cron',
      expression: '0 9 * * *',
      timezone: 'America/New_York',
    });
  });

  // NO FALLBACK. An agent that mistypes a zone must be told, not quietly
  // given a UTC schedule that fires an hour out for half the year.
  it('refuses an unresolvable zone, naming it, and stores nothing', async () => {
    const before = ((await call('patch_job_list', {})) as unknown as { jobs: StoredJob[] }).jobs
      .length;
    const res = await app.inject({
      method: 'POST',
      url: '/internal/jobs',
      headers: AUTH,
      payload: {
        name: 'bad zone',
        trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Europe/Landon' },
        action: ACTION,
      },
    });
    expect(res.statusCode).toBe(400);
    const text = res.body as string;
    expect(text).toMatch(/invalid IANA timezone/);
    expect(text).toMatch(/Europe\/Landon/);
    expect(text).toMatch(/timezone/);
    const after = ((await call('patch_job_list', {})) as unknown as { jobs: StoredJob[] }).jobs
      .length;
    expect(after).toBe(before);
  });
});
