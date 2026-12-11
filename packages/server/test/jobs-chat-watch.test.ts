// Chat watches (spec/08 § Chat watches): the sweep
// that removes a watch at its expiry or with its chat.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { ChatWatchReaper } from '../src/jobs/chat-watch-reaper.js';
import { JobStore } from '../src/jobs/store.js';

const silentLogger = pino({ level: 'silent' });
const HOOK = {
  type: 'webhook',
  check: { type: 'token', from: { in: 'header', name: 'x-test' } },
  secret: 's',
} as const;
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
