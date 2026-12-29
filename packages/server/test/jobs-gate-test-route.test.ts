// POST /api/jobs/gate-test (spec/08 § Gate): try a check once, saved job or not.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { JobGateTestResult } from '@patch/wire/jobs';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const gate = { hostId: 'd1', folder: '/work', command: 'echo go' };

describe('POST /api/jobs/gate-test', () => {
  let dir: string;
  let link: InProcessHostLink;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let auth: { authorization: string };
  let voice: { authorization: string };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-gate-test-'));
    const user = generateUserKeypair();
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'vo', surfaceKind: 'voice-app', label: 'vo', issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    link = new InProcessHostLink();
    built = await buildAll({
      logger: false,
      registry,
      dataDir: dir,
      hostLink: link,
      jobsWatch: false,
    });
    const mint = async (surfaceId: string, surfaceKind: 'web' | 'voice-app') => ({
      authorization: `Bearer ${await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId,
        surfaceKind,
        label: surfaceId,
      })}`,
    });
    auth = await mint('web', 'web');
    voice = await mint('vo', 'voice-app');
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The checks the host has been asked to run. */
  const asked = () =>
    link.sent.flatMap((s) => (s.event.type === 'job.exec_request' ? [s.event] : []));

  /** Post a test and have the host answer it as given. */
  const test = async (
    answer: { exitCode: number | null; stdout?: string; stderr?: string; error?: string },
    body: unknown = { gate },
  ) => {
    const before = asked().length;
    const pending = built.app.inject({
      method: 'POST',
      url: '/api/jobs/gate-test',
      headers: auth,
      payload: body as object,
    });
    for (let i = 0; i < 100 && asked().length === before; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const ask = asked().at(-1);
    if (ask === undefined) throw new Error('the host was not asked');
    await link.emit({
      type: 'job.exec_result',
      jobId: ask.jobId,
      fireId: ask.fireId,
      ok: answer.exitCode === 0,
      exitCode: answer.exitCode,
      durationMs: 3,
      stdout: answer.stdout ?? '',
      stderr: answer.stderr ?? '',
      ...(answer.error !== undefined ? { error: answer.error } : {}),
    });
    return { res: await pending, ask };
  };

  it('asks the host the very command it was given, and answers run with its output', async () => {
    const { res, ask } = await test({ exitCode: 0, stdout: 'one\ntwo\n' });
    expect(res.statusCode).toBe(200);
    expect(JobGateTestResult.parse(res.json())).toEqual({
      result: 'run',
      exitCode: 0,
      stdout: 'one\ntwo\n',
    });
    expect(ask).toMatchObject({
      hostId: 'd1',
      folder: '/work',
      command: 'echo go',
      timeoutMs: 60_000,
    });
  });

  it('answers skip with the reason, and broken with why', async () => {
    expect((await test({ exitCode: 1, stdout: 'not due\n' })).res.json()).toMatchObject({
      result: 'skip',
      reason: 'not due',
    });
    const broken = (await test({ exitCode: 3, stderr: 'boom' })).res.json();
    expect(broken).toMatchObject({ result: 'broken', exitCode: 3 });
    expect(broken.reason).toContain('boom');
  });

  it('leaves no run row, no alert and no job behind', async () => {
    await test({ exitCode: 2 });
    await test({ exitCode: 0 });
    expect(existsSync(join(dir, 'runs'))).toBe(false);
    const alerts = await built.app.inject({ method: 'GET', url: '/api/job-alerts', headers: auth });
    expect(alerts.json().alerts).toEqual([]);
    const jobs = await built.app.inject({ method: 'GET', url: '/api/jobs', headers: auth });
    expect(jobs.json().jobs).toEqual([]);
  });

  it('takes no word from an app on which chat wrote a command, for a check or for a job', async () => {
    const job = {
      name: 'j',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'script', hostId: 'd1', folder: '/work', command: 'true' },
    };
    const send = (method: 'POST' | 'PATCH', url: string, payload: object) =>
      built.app.inject({ method, url, headers: auth, payload });
    const claimed = { commandChatId: 'c1' };
    const { id } = (await send('POST', '/api/jobs', job)).json();
    const refused = [
      await send('POST', '/api/jobs', { ...job, ...claimed }),
      await send('PATCH', `/api/jobs/${id}`, claimed),
      await send('POST', '/api/jobs/gate-test', { gate, ...claimed }),
    ];
    expect(refused.map((r) => r.statusCode)).toEqual([400, 400, 400]);
    built.jobs.patch(id, claimed);
    expect((await send('PATCH', `/api/jobs/${id}`, { name: 'k' })).json()).not.toHaveProperty(
      'commandChatId',
    );
  });

  it('takes the check’s own time limit', async () => {
    const { ask } = await test({ exitCode: 0 }, { gate: { ...gate, timeoutMs: 5000 } });
    expect(ask).toMatchObject({ timeoutMs: 5000 });
  });

  it('refuses a body that is not a check, naming what is wrong', async () => {
    for (const payload of [{}, { gate: { hostId: 'd1' } }, { gate, commandChatId: 'c1' }]) {
      const res = await built.app.inject({
        method: 'POST',
        url: '/api/jobs/gate-test',
        headers: auth,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid body');
      expect(res.json().issues.length).toBeGreaterThan(0);
    }
    expect(asked()).toEqual([]);
  });

  it('a host that is not registered is 404, and one that is registered but away is broken', async () => {
    const unknown = await built.app.inject({
      method: 'POST',
      url: '/api/jobs/gate-test',
      headers: auth,
      payload: { gate: { ...gate, hostId: 'nowhere' } },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe('unknown_host');

    link.setHostId(null);
    const away = await built.app.inject({
      method: 'POST',
      url: '/api/jobs/gate-test',
      headers: auth,
      payload: { gate },
    });
    expect(away.statusCode).toBe(200);
    expect(away.json()).toMatchObject({ result: 'broken', exitCode: null });
    expect(away.json().reason).toContain('offline');
  });

  it('is closed to someone not signed in, and to the voice app', async () => {
    const anon = await built.app.inject({
      method: 'POST',
      url: '/api/jobs/gate-test',
      payload: { gate },
    });
    expect(anon.statusCode).toBe(401);
    const refused = await built.app.inject({
      method: 'POST',
      url: '/api/jobs/gate-test',
      headers: voice,
      payload: { gate },
    });
    expect(refused.statusCode).toBe(403);
    expect(asked()).toEqual([]);
  });
});
