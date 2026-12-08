// Chat watches (spec/08 § Tap, § Chat watches): the tap trigger, and the sweep
// that removes a watch at its expiry or with its chat.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { JobDispatcher } from '../src/jobs/dispatcher.js';
import { ChatWatchReaper } from '../src/jobs/chat-watch-reaper.js';
import { filterContext } from '../src/jobs/filter.js';
import { JobLogs } from '../src/jobs/logs.js';
import { JobStore } from '../src/jobs/store.js';

const silentLogger = pino({ level: 'silent' });
const HOOK = { type: 'webhook', scheme: 'bearer', secret: 's' } as const;
const CRON = { type: 'cron', expression: '* * * * *' } as const;
const ACTION = { type: 'spawn', hostId: 'd1', folder: '/work', prompt: 'go' } as const;
const MSG = { type: 'message', chatId: 'c1', prompt: 'fired', includePayload: true } as const;

describe('chat watches', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-chatwatch-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const makeStore = (nowMs?: () => number): JobStore =>
    new JobStore({ dataDir: dir, logger: silentLogger, watch: false, ...(nowMs ? { nowMs } : {}) });

  describe('tap validation', () => {
    it('accepts a tap of a webhook job and refuses anything else', async () => {
      const store = makeStore();
      try {
        const hook = store.create({ name: 'hook', trigger: HOOK, action: ACTION });
        const cron = store.create({ name: 'cron', trigger: CRON, action: ACTION });
        const tap = store.create({
          name: 'tap',
          trigger: { type: 'tap', jobId: hook.id },
          action: MSG,
        });
        expect(tap.trigger).toEqual({ type: 'tap', jobId: hook.id });
        expect(() =>
          store.create({ name: 'x', trigger: { type: 'tap', jobId: cron.id }, action: MSG }),
        ).toThrow(/webhook job/);
        expect(() =>
          store.create({ name: 'x', trigger: { type: 'tap', jobId: 'j_nope' }, action: MSG }),
        ).toThrow(/not found/);
      } finally {
        await store.close();
      }
    });

    it('stores ownerChatId and expiresAt, and clears expiresAt on patch null', async () => {
      const store = makeStore();
      try {
        const job = store.create({
          name: 'w',
          trigger: HOOK,
          action: MSG,
          ownerChatId: 'c1',
          expiresAt: 5_000_000_000_000,
        });
        expect(job.ownerChatId).toBe('c1');
        expect(job.expiresAt).toBe(5_000_000_000_000);
        expect(store.patch(job.id, { expiresAt: null }).expiresAt).toBeUndefined();
      } finally {
        await store.close();
      }
    });
  });

  describe('tap dispatch', () => {
    it('offers a delivery to enabled taps whose filter passes, and to no one else', async () => {
      const link = new InProcessHostLink();
      const store = makeStore();
      const logs = new JobLogs(dir);
      let n = 0;
      const disp = new JobDispatcher({
        dataDir: dir,
        timeZone: () => 'UTC',
        hostLink: link,
        logger: silentLogger,
        logs,
        jobs: store,
        idGenerator: () => `fire${++n}`,
        ackTimeoutMs: 5_000,
      });
      try {
        const hook = store.create({ name: 'hook', trigger: HOOK, action: ACTION });
        const anvesh = store.create({
          name: 'anvesh',
          trigger: { type: 'tap', jobId: hook.id },
          filter: "payload.from = 'anvesh'",
          action: ACTION,
        });
        store.create({
          name: 'everything',
          trigger: { type: 'tap', jobId: hook.id },
          action: ACTION,
        });
        const off = store.create({
          name: 'off',
          trigger: { type: 'tap', jobId: hook.id },
          action: ACTION,
        });
        store.disable(off.id);
        const other = store.create({ name: 'other', trigger: HOOK, action: ACTION });
        store.create({
          name: 'othertap',
          trigger: { type: 'tap', jobId: other.id },
          action: ACTION,
        });

        const spawns = (): number =>
          link.sent.filter((x) => x.event.type === 'chat.spawn_request').length;
        disp.fireTaps(hook.id, filterContext(Date.now(), { from: 'someone' }));
        await new Promise((r) => setTimeout(r, 20));
        expect(spawns()).toBe(1); // only "everything"
        disp.fireTaps(hook.id, filterContext(Date.now(), { from: 'anvesh' }));
        await new Promise((r) => setTimeout(r, 20));
        expect(spawns()).toBe(3); // + "anvesh" and "everything"
        expect(logs.readRuns(anvesh.id, 10).some((r) => r.trigger === 'tap')).toBe(true);
      } finally {
        disp.close();
        await store.close();
      }
    });
  });

  describe('reaper', () => {
    it('removes expired watches and those of archived or deleted chats, and nothing else', async () => {
      let now = 1_000;
      const store = makeStore(() => now);
      const statuses = new Map<string, 'active' | 'archived' | 'deleted'>([
        ['live', 'active'],
        ['old', 'archived'],
        ['gone', 'deleted'],
      ]);
      const reaper = new ChatWatchReaper({
        jobs: store,
        chatStatus: (id) => statuses.get(id),
        logger: silentLogger,
        nowMs: () => now,
      });
      try {
        const mk = (name: string, extra: object = {}) =>
          store.create({ name, trigger: HOOK, action: MSG, ...extra });
        const plain = mk('plain');
        const live = mk('live', { ownerChatId: 'live' });
        const unknown = mk('unknown', { ownerChatId: 'never-synced' });
        const timed = mk('timed', { ownerChatId: 'live', expiresAt: 2_000 });
        const archived = mk('archived', { ownerChatId: 'old' });
        const deleted = mk('deleted', { ownerChatId: 'gone' });

        expect(reaper.sweep()).toEqual(expect.arrayContaining([archived.id, deleted.id]));
        expect(store.get(timed.id)).not.toBeNull();
        now = 2_000;
        expect(reaper.sweep()).toEqual([timed.id]);
        for (const keep of [plain, live, unknown]) expect(store.get(keep.id)).not.toBeNull();
        expect(store.get(archived.id)).toBeNull();
        expect(store.get(deleted.id)).toBeNull();
      } finally {
        await store.close();
      }
    });
  });
});
