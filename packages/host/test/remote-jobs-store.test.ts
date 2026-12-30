// Group 10 BLOCKER B.8: RemoteJobsStore — relays patch.jobs.* over the
// host-link instead of mutating local state.

import { describe, it, expect } from 'vitest';
import { RemoteJobsStore, JobsLinkOfflineError } from '../src/jobs-interface.js';
import { serverAsksRig } from './helpers/server-asks.js';

describe('RemoteJobsStore', () => {
  it('emits a patch.jobs.request and resolves on the matching response', async () => {
    const { asks, sent, deliver } = serverAsksRig({ ids: ['req-1'] });
    const store = new RemoteJobsStore(asks);
    const promise = store.list();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'patch.jobs.request', op: 'list', requestId: 'req-1' });
    deliver({ type: 'patch.jobs.response', requestId: 'req-1', ok: true, result: [] });
    await expect(promise).resolves.toEqual([]);
  });

  it('rejects with JobsLinkOfflineError when link is offline (NO FALLBACK)', async () => {
    const store = new RemoteJobsStore(serverAsksRig({ online: false }).asks);
    await expect(
      store.create({
        name: 't',
        trigger: { type: 'cron', expression: '* * * * *' },
        action: { type: 'spawn', hostId: 'd1', folder: '/x' },
      }),
    ).rejects.toBeInstanceOf(JobsLinkOfflineError);
  });

  it('routes a not_found error response back as a rejection', async () => {
    const { asks, deliver } = serverAsksRig({ ids: ['req-2'] });
    const store = new RemoteJobsStore(asks);
    const promise = store.get('j_missing');
    deliver({
      type: 'patch.jobs.response',
      requestId: 'req-2',
      ok: false,
      error: { code: 'not_found', message: 'job not found: j_missing' },
    });
    await expect(promise).rejects.toMatchObject({ name: 'JobNotFoundError' });
  });

  // Issue #23: an invalid_input response (bad cron / JSONata rejected by the
  // server's single semantic gate) must reject with a JobInvalidInputError so
  // the host UDS surfaces a 400 to the creating agent — never a silent 200.
  it('routes an invalid_input error response back as a JobInvalidInputError', async () => {
    const { asks, deliver } = serverAsksRig({ ids: ['req-inv'] });
    const store = new RemoteJobsStore(asks);
    const promise = store.create({
      name: 'bad',
      trigger: { type: 'cron', expression: 'not a cron' },
      action: { type: 'spawn', hostId: 'd1', folder: '/x' },
    });
    deliver({
      type: 'patch.jobs.response',
      requestId: 'req-inv',
      ok: false,
      error: { code: 'invalid_input', message: 'invalid cron expression: not a cron' },
    });
    await expect(promise).rejects.toMatchObject({ name: 'JobInvalidInputError' });
  });

  it('times out when no response arrives', async () => {
    const store = new RemoteJobsStore(serverAsksRig().asks, 30);
    await expect(store.list()).rejects.toThrow(/timed out/);
  });
});
