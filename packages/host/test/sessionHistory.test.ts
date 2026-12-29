// The host's session-history service (spec/02 § Session history): sizes by chat status, clearing by scope, the
// chats it will not clear, and the startup clear of chats archived long enough.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStatus, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { handleSessionHistoryRequest } from '../src/link/surfaceRequests.js';
import { SessionHistory } from '../src/chat/sessionHistory.js';
import { chatClaudeDir } from '../src/claudeSessionStore.js';
import { HARNESS_TRAITS } from '../src/harnesses.js';
import { chatDirOf, createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const DAY = 24 * 3_600_000;
const NOW = 1_700_000_000_000;
const idle: SdkBackend = withSessions({
  run: async function* () {
    yield { type: 'result', sessionId: 'sess-1' };
  },
});
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-history-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-history-folder-')));
  dirs.push(home, folder);
  const store = createMetaStore(home);
  let n = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: store,
    sdkBackend: idle,
    ...withAvailability(fakeAccountService()),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => NOW,
    generateChatId: () => `chat-${++n}`,
  });
  /** A chat with `bytes` of Claude session data, left in `status` since `archivedAt`. */
  const chat = async (status: ChatStatus, bytes: number, archivedAt: number | null = null) => {
    const chatId = await daemon.spawner.spawn({ folder });
    store.update(chatId, (m) => ({ ...m, status, archivedAt }));
    // The loaded state is what the service reads for a chat the host has open.
    const loaded = daemon.chatState.loaded(chatId);
    if (loaded) Object.assign(loaded, { status, archivedAt });
    const dir = chatDirOf(store, chatId);
    mkdirSync(join(chatClaudeDir(dir), 'projects', '-work'), { recursive: true });
    writeFileSync(join(chatClaudeDir(dir), 'projects', '-work', 's.jsonl'), 'x'.repeat(bytes));
    writeFileSync(join(chatClaudeDir(dir), 'settings.json'), '{}');
    return { chatId, dir };
  };
  const has = (dir: string): boolean => existsSync(join(chatClaudeDir(dir), 'projects'));
  return { daemon, store, chat, has };
}

describe('session history service', () => {
  it('reports sizes split by chat status', async () => {
    const { daemon, chat } = await setup();
    await chat('active', 1000);
    await chat('archived', 400);
    await chat('archived', 300);
    await chat('errored', 20);
    expect(await daemon.sessionHistory.sizes()).toEqual({
      active: 1000,
      archived: 700,
      errored: 20,
      unreadable: 0,
    });
    daemon.shutdown();
  });

  it('clears archived chats only for the archived scope, keeping Patch’s record and the settings file', async () => {
    const { daemon, chat, has, store } = await setup();
    const active = await chat('active', 10);
    const archived = await chat('archived', 400);
    const errored = await chat('errored', 20);

    const result = await daemon.sessionHistory.clear('archived');

    expect(result).toEqual({ bytesFreed: 400, chatsCleared: 1, skipped: [] });
    expect(has(archived.dir)).toBe(false);
    expect(has(active.dir)).toBe(true);
    expect(has(errored.dir)).toBe(true);
    expect(existsSync(join(chatClaudeDir(archived.dir), 'settings.json'))).toBe(true);
    // The chat itself, and its record of a session, stay: resuming it takes the lost-session path.
    expect(store.read(archived.chatId)).toBeDefined();
    daemon.shutdown();
  });

  it('archived-and-errored adds the errored chats; all-idle reaches every chat', async () => {
    const { daemon, chat, has } = await setup();
    const active = await chat('active', 10);
    const archived = await chat('archived', 400);
    const errored = await chat('errored', 20);

    expect(await daemon.sessionHistory.clear('archived-and-errored')).toMatchObject({
      bytesFreed: 420,
      chatsCleared: 2,
    });
    expect(has(archived.dir) || has(errored.dir)).toBe(false);
    expect(has(active.dir)).toBe(true);

    expect(await daemon.sessionHistory.clear('all-idle')).toMatchObject({
      bytesFreed: 10,
      chatsCleared: 1,
    });
    expect(has(active.dir)).toBe(false);
    daemon.shutdown();
  });

  it('never clears a chat that is in use, and says it skipped it', async () => {
    const { daemon, chat, has } = await setup();
    const busy = await chat('active', 50);
    const quiet = await chat('active', 7);
    const history = new SessionHistory(daemon, (id) => id === busy.chatId);

    const result = await history.clear('all-idle');

    expect(result).toEqual({
      bytesFreed: 7,
      chatsCleared: 1,
      skipped: [{ chatId: busy.chatId, reason: 'in_use' }],
    });
    expect(has(busy.dir)).toBe(true);
    expect(has(quiet.dir)).toBe(false);
    daemon.shutdown();
  });

  it('reports a chat whose clearing fails, and carries on with the rest', async () => {
    const { daemon, chat, has } = await setup();
    const broken = await chat('archived', 5);
    const fine = await chat('archived', 6);
    const real = HARNESS_TRAITS.claude.clearSessionData;
    const spy = vi
      .spyOn(HARNESS_TRAITS.claude, 'clearSessionData')
      .mockImplementation(async (dir) => {
        if (dir === broken.dir) throw new Error('disk said no');
        return real(dir);
      });
    try {
      const result = await daemon.sessionHistory.clear('archived');
      expect(result.bytesFreed).toBe(6);
      expect(result.skipped).toEqual([
        { chatId: broken.chatId, reason: 'failed', message: 'disk said no' },
      ]);
      expect(has(fine.dir)).toBe(false);
    } finally {
      spy.mockRestore();
    }
    daemon.shutdown();
  });

  it('clears the chats archived before the cutoff, and no other', async () => {
    const { daemon, chat, has } = await setup();
    const old = await chat('archived', 40, NOW - 40 * DAY);
    const recent = await chat('archived', 30, NOW - 2 * DAY);
    const undated = await chat('archived', 20, null);
    const active = await chat('active', 10);

    const result = await daemon.sessionHistory.clearArchivedBefore(NOW - 30 * DAY);

    expect(result).toEqual({ bytesFreed: 40, chatsCleared: 1, skipped: [] });
    expect(has(old.dir)).toBe(false);
    expect(has(recent.dir)).toBe(true);
    expect(has(undated.dir)).toBe(true);
    expect(has(active.dir)).toBe(true);
    daemon.shutdown();
  });
});

describe('patch.session_history.request', () => {
  const log = pino({ level: 'silent' });
  const run = async (event: object, history: object) => {
    const sent: WireEvent[] = [];
    await handleSessionHistoryRequest(
      { type: 'patch.session_history.request', requestId: 'r1', hostId: 'd1', ...event } as never,
      history as never,
      (e) => sent.push(e),
      log,
      'd1',
    );
    return sent;
  };
  const cleared = { bytesFreed: 1, chatsCleared: 1, skipped: [] };

  it('answers sizes, and a clear with its scope', async () => {
    const calls: string[] = [];
    const history = {
      sizes: async () => ({ active: 1, archived: 2, errored: 3, unreadable: 0 }),
      clear: async (scope: string) => (calls.push(scope), cleared),
    };
    expect(await run({ op: 'sizes' }, history)).toEqual([
      {
        type: 'patch.session_history.response',
        requestId: 'r1',
        hostId: 'd1',
        ok: true,
        sizes: { active: 1, archived: 2, errored: 3, unreadable: 0 },
      },
    ]);
    expect(await run({ op: 'clear', scope: 'all-idle' }, history)).toMatchObject([
      { ok: true, cleared },
    ]);
    expect(calls).toEqual(['all-idle']);
  });

  it('refuses a clear with no scope, and reports a failure rather than answering zero', async () => {
    const never = async () => {
      throw new Error('should not run');
    };
    expect(await run({ op: 'clear' }, { sizes: never, clear: never })).toMatchObject([
      { ok: false, error: { code: 'invalid' } },
    ]);
    const boom = async () => {
      throw new Error('boom');
    };
    expect(await run({ op: 'sizes' }, { sizes: boom, clear: boom })).toMatchObject([
      { ok: false, error: { code: 'internal', message: 'boom' } },
    ]);
  });
});
