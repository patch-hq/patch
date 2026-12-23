// A job's concurrency slot, on the real server with a real host (the SDK is the only mock): a slot is held
// until the chat's turn ends, so a fire waits for the one before it and they run in order.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { startHarness, until as waitFor, type E2EHarness } from './harness.js';

const TURN_MS = 700;
interface Run {
  ts: number;
  status: string;
  action: { chatId: string };
}
const until = (pred: () => boolean | Promise<boolean>) => waitFor(pred, 8000, 'job slot');

describe('a concurrency slot is held until the chat’s turn ends [real server + host]', () => {
  let h: E2EHarness;
  let jwt: string;
  beforeEach(async () => {
    h = await startHarness({ unsyncedOutbox: true, turnDelayMs: TURN_MS });
    jwt = await h.mintSurface('jobs-concurrency');
  });
  afterEach(() => h.close());

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${h.httpBase}${path}`, {
      method,
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: res.status,
      json: (await res.json()) as { id: string; status: string; inFlight: number; runs: Run[] },
    };
  };
  /** The chats the job has started, in the order they were. */
  let jobId = '';
  const started = async (): Promise<string[]> => {
    const { runs } = (await api('GET', `/api/jobs/${jobId}/runs`)).json;
    return runs
      .filter((r) => r.status === 'ok')
      .sort((a, b) => a.ts - b.ts)
      .map((r) => r.action.chatId);
  };
  const working = (chatId: string): boolean =>
    h.built.chatState.held(chatId)?.chatStatus?.state === 'running';

  async function createJob(action: Record<string, unknown>): Promise<void> {
    const created = await api('POST', '/api/jobs', {
      name: 'serialised',
      concurrency: 1,
      trigger: { type: 'cron', expression: '0 0 1 1 *' },
      action: { hostId: h.hostId, folder: h.folder, prompt: 'go', ...action },
    });
    expect(created.status).toBe(201);
    jobId = created.json.id;
  }

  it('a spawn job runs three fires one after another, each starting when the last chat’s turn ends', async () => {
    await createJob({ type: 'spawn' });
    const answers = [];
    for (let n = 0; n < 3; n++) answers.push((await api('POST', `/api/jobs/${jobId}/run`)).json);
    expect(answers.map((a) => a.status)).toEqual(['sent', 'queued', 'queued']);

    await until(async () => (await started()).length === 1);
    const [first] = (await started()) as [string];
    await until(() => working(first));
    // The turn is in flight: nothing else has been started.
    expect(await started()).toEqual([first]);

    await until(async () => (await started()).length === 2);
    expect(working(first)).toBe(false);
    const second = (await started())[1] as string;
    await until(() => working(second));
    expect(await started()).toHaveLength(2);

    await until(async () => (await started()).length === 3);
    expect(working(second)).toBe(false);
  });

  it('a keyed continue job holds its slot while its chat works, and gives it back when the turn ends', async () => {
    await createJob({ type: 'continue', key: 'subject' });
    expect((await api('POST', `/api/jobs/${jobId}/run`)).json.status).toBe('sent');
    await until(async () => (await started()).length === 1);
    const [chatId] = (await started()) as [string];
    await until(() => working(chatId));
    expect((await api('GET', `/api/jobs/${jobId}`)).json).toMatchObject({ inFlight: 1 });

    await until(() => !working(chatId));
    await until(async () => (await api('GET', `/api/jobs/${jobId}`)).json.inFlight === 0);
  });
});
