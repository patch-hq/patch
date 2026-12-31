// Fires that arrive together for a chat that does not exist yet, on the real server with a real host (the SDK
// is the only mock): the first makes the chat and the rest message it, and none of them is lost.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { rmSync } from 'node:fs';
import { chatDirOf } from '../../../host/src/meta.js';
import { startHarness, until as waitFor, type E2EHarness } from './harness.js';

interface Run {
  ts: number;
  status: string;
  error?: string;
  action: { chatId: string };
}
const until = (pred: () => boolean | Promise<boolean>) => waitFor(pred, 10_000, 'job runs');

describe('fires into a chat still being made [real server + host]', () => {
  let h: E2EHarness;
  let jwt: string;
  const prompts: string[] = [];
  beforeEach(async () => {
    prompts.length = 0;
    h = await startHarness({
      unsyncedOutbox: true,
      wrapSdk: (mock) => ({
        run: (o) => {
          prompts.push(String(o.prompt));
          return mock.run(o);
        },
      }),
    });
    jwt = await h.mintSurface('jobs-first-fires');
    // With more than one host the server cannot guess which one a chat it has not heard of lives on.
    await h.addHost('second-host');
  });
  afterEach(() => h.close());

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${h.httpBase}${path}`, {
      method,
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as { id: string; runs: Run[] } };
  };

  it('three fires at once into a new keyed chat all reach it', async () => {
    const created = await api('POST', '/api/jobs', {
      name: 'together',
      trigger: { type: 'cron', expression: '0 0 1 1 *' },
      action: {
        type: 'continue',
        key: 'subject',
        hostId: h.hostId,
        folder: h.folder,
        prompt: 'go',
      },
    });
    expect(created.status).toBe(201);
    const jobId = created.json.id;
    await Promise.all([0, 1, 2].map(() => api('POST', `/api/jobs/${jobId}/run`)));

    const runs = async (): Promise<Run[]> =>
      (await api('GET', `/api/jobs/${jobId}/runs`)).json.runs;
    await until(async () => (await runs()).filter((r) => r.status === 'ok').length === 3);
    const all = await runs();
    expect(all.filter((r) => r.status === 'dispatch-error')).toEqual([]);
    expect(new Set(all.filter((r) => r.status === 'ok').map((r) => r.action.chatId)).size).toBe(1);
    await until(() => prompts.length === 3);
  });

  it('fires into a kept chat its host has lost make it again, and none of them is lost', async () => {
    const created = await api('POST', '/api/jobs', {
      name: 'kept',
      trigger: { type: 'cron', expression: '0 0 1 1 *' },
      queueing: { mode: 'queue', concurrency: 1 },
      action: {
        type: 'continue',
        key: 'subject',
        hostId: h.hostId,
        folder: h.folder,
        prompt: 'go',
      },
    });
    expect(created.status).toBe(201);
    const jobId = created.json.id;
    const settled = async (): Promise<Run[]> =>
      (await api('GET', `/api/jobs/${jobId}/runs`)).json.runs.filter((r) => r.status !== 'queued');
    const fire = () => api('POST', `/api/jobs/${jobId}/run`);
    await fire();
    await until(async () => (await settled()).length === 1);
    const { chatId } = (await settled())[0]!.action;
    await until(() => h.built.chatState.held(chatId)?.chatStatus?.state === 'idle');

    rmSync(chatDirOf(h.daemon.metaStore, chatId), { recursive: true, force: true });
    h.daemon.chatState.delete(chatId);
    await Promise.all([fire(), fire()]);

    await until(async () => (await settled()).length === 3);
    expect((await settled()).map((r) => [r.status, r.action.chatId])).toEqual(
      Array.from({ length: 3 }, () => ['ok', chatId]),
    );
    await until(() => prompts.length === 3);
    await until(() => h.built.chatState.held(chatId)?.chatStatus?.state === 'idle');
  });
});
