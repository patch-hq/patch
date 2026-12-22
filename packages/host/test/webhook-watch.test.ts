// patch_watch_webhook* control routes (spec/08 § Chat watches): a watch is a
// job owned by the calling chat.

import { planWebhookWatch } from '../src/webhookWatch.js';
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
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

const NOW = 1_700_000_000_000;
const AUTH = { authorization: 'Bearer local-secret' };

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-wwatch-'));
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => NOW,
  });
  const jobs = new MemoryJobsStore({ now: () => NOW });
  const app = await buildControl(testControlDeps({ localKey: 'local-secret', daemon, jobs }));
  return { app, jobs };
}

describe('webhook watches', () => {
  it('a new hook belongs to the caller, carries filter and expiry, and returns its secret', async () => {
    const { app, jobs } = await setup();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/webhook-watch',
        headers: AUTH,
        payload: {
          chatId: 'c1',
          filter: "payload.from = 'anvesh'",
          for: '2h',
          message: 'Anvesh wrote',
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        id: string;
        hookPath: string;
        secret: string;
        expiresAt: string;
      };
      expect(body.hookPath).toBe(`/api/webhooks/${body.id}`);
      expect(body.secret).toHaveLength(48);
      const job = jobs.get(body.id)!;
      expect(job.ownerChatId).toBe('c1');
      expect(Math.abs(job.expiresAt! - (Date.now() + 2 * 3_600_000))).toBeLessThan(10_000);
      expect(job.filter).toBe("payload.from = 'anvesh'");
      // The server turns the check and secret into the watch's own address; the
      // in-memory store used here names it after the job.
      expect(job.trigger).toMatchObject({ type: 'webhook', address: body.id });
      expect(planWebhookWatch({ chatId: 'c1' }).job.trigger).toMatchObject({
        type: 'webhook',
        check: { type: 'token', from: { in: 'header', name: 'authorization' }, prefix: 'Bearer ' },
      });
      expect(job.action).toMatchObject({
        type: 'message',
        chatId: 'c1',
        prompt: 'Anvesh wrote',
        includePayload: true,
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a jobId: a watch always has its own hook', async () => {
    const { app } = await setup();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/webhook-watch',
        headers: AUTH,
        payload: { chatId: 'c1', jobId: 'j_src' },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('refuses both until and for, a bad time, and one already past', async () => {
    const { app } = await setup();
    try {
      for (const payload of [
        { until: '2099-01-01T00:00:00Z', for: '1h' },
        { until: 'soon' },
        { until: '2001-01-01T00:00:00Z' },
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/internal/webhook-watch',
          headers: AUTH,
          payload: { chatId: 'c1', ...payload },
        });
        expect(res.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it("lists only the caller's watches and cancels only the caller's", async () => {
    const { app, jobs } = await setup();
    try {
      const make = async (chatId: string) =>
        (
          await app.inject({
            method: 'POST',
            url: '/internal/webhook-watch',
            headers: AUTH,
            payload: { chatId },
          })
        ).json() as { id: string };
      const mine = await make('c1');
      const theirs = await make('c2');
      const list = await app.inject({
        method: 'GET',
        url: '/internal/webhook-watch?chatId=c1',
        headers: AUTH,
      });
      expect((list.json() as { watches: { id: string }[] }).watches.map((w) => w.id)).toEqual([
        mine.id,
      ]);
      const other = await app.inject({
        method: 'POST',
        url: '/internal/webhook-watch/cancel',
        headers: AUTH,
        payload: { chatId: 'c1', id: theirs.id },
      });
      expect(other.statusCode).toBe(404);
      expect(jobs.get(theirs.id)).not.toBeNull();
      const ok = await app.inject({
        method: 'POST',
        url: '/internal/webhook-watch/cancel',
        headers: AUTH,
        payload: { chatId: 'c1', id: mine.id },
      });
      expect(ok.statusCode).toBe(200);
      expect(jobs.get(mine.id)).toBeNull();
    } finally {
      await app.close();
    }
  });
});
