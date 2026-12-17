// The account's read mark store (spec/05 § Chat status).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadMarkStore, type ReadMarkChange } from '../src/read-marks.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-read-marks-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const error = vi.fn();
const unreadable = vi.fn();
const logger = { warn: vi.fn(), error };

function rig(chats: Record<string, number | undefined>, opts: { dataDir?: string } = {}) {
  const store = new ReadMarkStore({
    ...(opts.dataDir !== undefined ? { dataDir: opts.dataDir } : {}),
    logger,
    onUnreadable: unreadable,
  });
  const changes: ReadMarkChange[] = [];
  store.onChange((c) => changes.push(c));
  const rows = (ids: string[]) => ids.map((chatId) => ({ chatId, lastMessageSeq: chats[chatId] }));
  return { store, chats, changes, rows };
}

describe('ReadMarkStore', () => {
  it('starts with no marks: a chat is unread from its first message', () => {
    const { store } = rig({ a: 7 }, { dataDir: dir });
    expect(store.get('a')).toBe(-1);
  });

  it('keeps its marks across a restart', () => {
    const first = rig({ a: 5 }, { dataDir: dir });
    first.chats['a'] = 9;
    first.store.markRead(first.rows(['a']));
    expect(rig({ a: 9 }, { dataDir: dir }).store.get('a')).toBe(9);
  });

  it('reads to the server’s own newest message, whatever a surface has loaded', () => {
    const { store, chats, changes, rows } = rig({ a: 5 });
    chats['a'] = 12;
    expect(store.markRead(rows(['a']), 'web')).toEqual(['a']);
    expect(store.get('a')).toBe(12);
    expect(changes).toEqual([{ chatIds: ['a'], surfaceId: 'web' }]);
  });

  it('marks unread by dropping the mark one below the newest message', () => {
    const { store, rows } = rig({ a: 5 });
    store.markRead(rows(['a']));
    store.markUnread(rows(['a']));
    expect(store.get('a')).toBe(4);
  });

  it('leaves a chat that is already unread, and a chat with no message, alone', () => {
    const { store, chats, changes, rows } = rig({ a: 5 });
    chats['a'] = 8;
    expect(store.markUnread(rows(['a']))).toEqual([]);
    expect(store.markRead(rows(['none']))).toEqual([]);
    expect(store.markUnread(rows(['none']))).toEqual([]);
    expect(store.markRead(rows(['a']))).toEqual(['a']);
    expect(store.markRead(rows(['a']))).toEqual([]);
    expect(changes).toHaveLength(1);
  });

  it('never lowers a mark by reading', () => {
    const { store, chats, rows } = rig({ a: 9 });
    store.markRead(rows(['a']));
    chats['a'] = 4;
    expect(store.markRead(rows(['a']))).toEqual([]);
    expect(store.get('a')).toBe(9);
  });

  it('forgets a chat that is gone', () => {
    const first = rig({ a: 5 }, { dataDir: dir });
    first.store.markRead(first.rows(['a']));
    first.store.forget('a');
    expect(JSON.parse(readFileSync(join(dir, 'read-marks.json'), 'utf8'))).toEqual({});
  });

  it('says so loudly and in words when the file cannot be read', () => {
    writeFileSync(join(dir, 'read-marks.json'), '{"a": "x"');
    error.mockClear();
    unreadable.mockClear();
    const { store } = rig({ a: 6 }, { dataDir: dir });
    expect(store.get('a')).toBe(-1);
    expect(error).toHaveBeenCalledOnce();
    expect(unreadable).toHaveBeenCalledWith(expect.stringContaining('every chat shows as unread'));
  });

  it('writes nothing for a change that moved no mark', () => {
    const { store, rows } = rig({ a: 5 }, { dataDir: dir });
    store.markRead(rows(['a']));
    rmSync(join(dir, 'read-marks.json'));
    store.markRead(rows(['a']));
    expect(existsSync(join(dir, 'read-marks.json'))).toBe(false);
  });

  it('marks thousands of chats in one write and one change', () => {
    const chats = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`c${i}`, 1]));
    const { store, changes, rows } = rig(chats, { dataDir: dir });
    for (const id of Object.keys(chats)) chats[id] = 2;
    expect(store.markRead(rows(Object.keys(chats)))).toHaveLength(20_000);
    expect(changes).toHaveLength(1);
  });

  it('survives a handler that throws', () => {
    const { store, chats, rows } = rig({ a: 1 });
    store.onChange(() => {
      throw new Error('boom');
    });
    chats['a'] = 2;
    expect(store.markRead(rows(['a']))).toEqual(['a']);
  });
});
