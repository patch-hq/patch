// The server owns what it last knew about each chat (spec/01 § Chat state): the
// mirror is saved as it changes and read back at startup, so a restart begins
// from that rather than from nothing.

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { ChatRegistry } from '../src/chat-registry.js';
import { turnEnded, turnStarted } from './support/turn-facts.js';

const logger = pino({ level: 'silent' });

const spawned = (chatId: string, hostId = 'd1'): WireEvent =>
  ({ type: 'chat.spawned', chatId, hostId, folder: `/w/${chatId}` }) as WireEvent;

const state = (chatId: string, activity: string, over: Record<string, unknown> = {}): WireEvent =>
  ({
    type: 'chat.state',
    chatId,
    hostId: 'd1',
    activity,
    permissionMode: 'auto',
    folder: `/w/${chatId}`,
    lastUpdated: 100,
    ...over,
  }) as WireEvent;

const foldersList = (hostId: string): WireEvent =>
  ({ type: 'folders.list', hostId, roots: [], recent: [] }) as WireEvent;

describe('ChatRegistry persistence', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-reg-'));
    path = join(dir, 'chat-registry.json');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const make = (jobId: string | null = null): ChatRegistry =>
    new ChatRegistry({ logger, persistPath: path, jobChatLinks: { get: () => jobId } });

  test('starts from what it knew: status, host, job and time survive a restart', () => {
    const first = make('j_1');
    first.observe(spawned('c1'));
    first.observe(state('c1', 'idle', { lastUpdated: 777, status: 'active' }));
    first.flush();

    const second = make();
    expect(second.get('c1')).toMatchObject({
      chatId: 'c1',
      status: 'active',
      hostId: 'd1',
      jobId: 'j_1',
      lastUpdated: 777,
    });
  });

  test('the chat a spawn localId made is found again after a restart and a chat.state', () => {
    const first = make();
    first.observe(spawned('c1'));
    first.recordSpawnLocalId('c1', 'draft-1');
    first.observe(state('c1', 'idle'));
    first.flush();

    const second = make();
    expect(second.chatForSpawnLocalId('draft-1')?.chatId).toBe('c1');
    second.remove('c1');
    expect(second.chatForSpawnLocalId('draft-1')).toBeUndefined();
  });

  test('a restored chat takes chat.state without being announced again', () => {
    const first = make();
    first.observe(spawned('c1'));
    first.observe(state('c1', 'running'));
    first.flush();

    const second = make();
    second.observe(state('c1', 'idle', { lastUpdated: 900 }));
    expect(second.get('c1')).toMatchObject({ lastUpdated: 900 });
  });

  test('a chat the server never knew is still refused a row from a bare chat.state', () => {
    const r = make();
    r.observe(state('ghost', 'idle'));
    expect(r.get('ghost')).toBeUndefined();
  });

  test('is written a moment after a change, without being asked', async () => {
    const r = make();
    r.observe(spawned('c1'));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(JSON.parse(readFileSync(path, 'utf8').split('\n')[0]!).c.chatId).toBe('c1');
  });

  test('keeps an error, a removal, a delete and a move', () => {
    const first = make();
    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      first.observe(spawned(id));
      first.observe(turnStarted(id));
    }
    first.observe(turnEnded('c1', 'failed', { code: 'internal', message: 'x' }));
    first.remove('c2');
    first.setDeleted('c3', true);
    first.rehome('c4', 'd2', '/elsewhere');
    first.flush();

    const second = make();
    expect(second.get('c1')?.chatStatus).toMatchObject({ state: 'failed', reason: 'internal' });
    expect(second.get('c2')).toBeUndefined();
    expect(second.get('c3')?.status).toBe('deleted');
    expect(second.get('c4')).toMatchObject({ hostId: 'd2', folder: '/elsewhere' });
  });

  test('the server’s record decides a chat exists: a host that no longer lists it does not remove it', () => {
    const first = make();
    first.observe(spawned('kept'));
    first.observe(spawned('folder-missing'));
    first.flush();

    const second = make();
    second.observe(spawned('kept'));
    second.observe({ ...foldersList('d1'), chatIds: ['kept'] } as WireEvent);
    second.observe(foldersList('d1'));
    expect(second.get('kept')).toBeDefined();
    expect(second.get('folder-missing')).toMatchObject({ hostId: 'd1' });
    second.flush();
    expect(make().get('folder-missing')).toBeDefined();
  });

  test('starts empty, saying so, when the saved index is damaged before its last line', () => {
    writeFileSync(path, '{not json\n{"x":"c1"}\n');
    const warnings: string[] = [];
    const r = new ChatRegistry({
      logger: { warn: (_o: unknown, msg?: string) => warnings.push(String(msg)) },
      persistPath: path,
    });
    expect(r.size()).toBe(0);
    expect(warnings.join(' ')).toContain('could not read the saved chat index');
  });

  test('without a path it stays in memory only', () => {
    const r = new ChatRegistry({ logger });
    r.observe(spawned('c1'));
    r.flush();
    expect(r.size()).toBe(1);
  });

  describe('reading an odd saved file', () => {
    // `body` is the old whole-file shape; write it as index lines.
    const read = (body: { chats?: unknown[] }): ChatRegistry => {
      const lines = (body.chats ?? []).map((c) => JSON.stringify({ c }));
      writeFileSync(path, lines.join('\n') + (lines.length ? '\n' : ''));
      return new ChatRegistry({ logger, persistPath: path });
    };

    test('a file with no chats is an empty mirror', () => {
      expect(read({}).size()).toBe(0);
    });

    test('skips an entry with no chat id, an empty one, or that is not an object', () => {
      const good = { chatId: 'c1', hostId: 'd1', activity: 'idle', status: 'active' };
      const r = read({ chats: [null, {}, { chatId: '' }, { chatId: 7 }, good] });
      expect(r.size()).toBe(1);
      expect(r.get('c1')).toBeDefined();
    });
  });
});

// The index holds three kinds of line per chat (row, worked-at, facts). It is
// rewritten only once it has grown to twice that: rewriting it on every flush
// once an account had more than ~1,000 chats froze the server for seconds at a time.
describe('ChatRegistry index compaction', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-reg-compact-'));
    path = join(dir, 'chat-index.jsonl');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const lineCount = () => readFileSync(path, 'utf8').split('\n').filter(Boolean).length;
  const inode = () => statSync(path).ino;

  // Each working chat writes a row and its facts.
  const busy = (r: ChatRegistry, n: number) => {
    for (let i = 0; i < n; i += 1) {
      r.observe(spawned(`c${i}`));
      r.observe(turnStarted(`c${i}`));
    }
  };

  test('a compact index of many chats is appended to, not rewritten, on the next flush', () => {
    const r = new ChatRegistry({ logger, persistPath: path });
    busy(r, 1_500);
    r.flush();
    const lines = lineCount();
    expect(lines).toBe(3_000);
    const before = inode();
    r.observe(turnEnded('c1'));
    r.flush();
    expect(inode()).toBe(before);
    expect(lineCount()).toBeGreaterThan(lines);
  });

  test('is rewritten off the loop once it doubles, keeping lines written during the rewrite', async () => {
    const r = new ChatRegistry({ logger, persistPath: path });
    busy(r, 100);
    r.flush();
    const live = lineCount();
    const before = inode();
    // Superseded lines: the same chats changing again and again.
    let round = 0;
    while (inode() === before) {
      round += 1;
      for (let i = 0; i < 100; i += 1) {
        r.observe(
          state(`c${i}`, 'idle', { lastUpdated: 1_000 + round, statusSummary: `r${round}` }),
        );
      }
      r.flush();
      // While the rewrite is in flight, one more change lands.
      r.observe(state('c7', 'idle', { lastUpdated: 99_999, statusSummary: 'during' }));
      r.flush();
      await r.idle();
      if (round > 100) throw new Error('never compacted');
    }
    expect(lineCount()).toBeLessThan(live + 300);
    const reread = new ChatRegistry({ logger, persistPath: path });
    expect(reread.get('c7')).toMatchObject({ lastUpdated: 99_999, statusSummary: 'during' });
    expect(reread.size()).toBe(100);
  });
});
