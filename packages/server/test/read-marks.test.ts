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

const warn = vi.fn();
const logger = { warn };

function rig(chats: Record<string, number | undefined>, opts: { dataDir?: string } = {}) {
  const store = new ReadMarkStore({
    ...(opts.dataDir !== undefined ? { dataDir: opts.dataDir } : {}),
    logger,
    source: {
      chatIds: () => Object.keys(chats),
      lastMessageSeq: (id) => chats[id],
    },
  });
  const changes: ReadMarkChange[] = [];
  store.onChange((c) => changes.push(c));
  return { store, chats, changes };
}

describe('ReadMarkStore', () => {
  it('seeds every chat that has a message as read on the first run, and no other', () => {
    const { store } = rig({ a: 7, b: 0, c: undefined }, { dataDir: dir });
    expect([store.get('a'), store.get('b'), store.get('c')]).toEqual([7, 0, -1]);
  });

  it('seeds once: a chat that appears later is unread from its first message', () => {
    rig({ a: 3 }, { dataDir: dir });
    const { store, chats } = rig({ a: 3, late: 4 }, { dataDir: dir });
    chats['late'] = 4;
    expect(store.get('late')).toBe(-1);
  });

  it('keeps its marks across a restart', () => {
    const first = rig({ a: 5 }, { dataDir: dir });
    first.chats['a'] = 9;
    first.store.markRead(['a']);
    expect(rig({ a: 9 }, { dataDir: dir }).store.get('a')).toBe(9);
  });

  it('reads to the server’s own newest message, whatever a surface has loaded', () => {
    const { store, chats, changes } = rig({ a: 5 });
    chats['a'] = 12;
    expect(store.markRead(['a'], 'web')).toEqual(['a']);
    expect(store.get('a')).toBe(12);
    expect(changes).toEqual([{ chatIds: ['a'], surfaceId: 'web' }]);
  });

  it('marks unread by dropping the mark one below the newest message', () => {
    const { store, chats } = rig({ a: 5 });
    chats['a'] = 5;
    store.markUnread(['a']);
    expect(store.get('a')).toBe(4);
  });

  it('leaves a chat that is already unread, and a chat with no message, alone', () => {
    const { store, chats, changes } = rig({ a: 5 });
    chats['a'] = 8;
    expect(store.markUnread(['a'])).toEqual([]);
    expect(store.markRead(['none'])).toEqual([]);
    expect(store.markUnread(['none'])).toEqual([]);
    expect(store.markRead(['a'])).toEqual(['a']);
    expect(store.markRead(['a'])).toEqual([]);
    expect(changes).toHaveLength(1);
  });

  it('never lowers a mark by reading', () => {
    const { store, chats } = rig({ a: 9 });
    chats['a'] = 4;
    expect(store.markRead(['a'])).toEqual([]);
    expect(store.get('a')).toBe(9);
  });

  it('forgets a chat that is gone', () => {
    const first = rig({ a: 5 }, { dataDir: dir });
    first.store.forget('a');
    expect(JSON.parse(readFileSync(join(dir, 'read-marks.json'), 'utf8'))).toEqual({});
  });

  it('logs an unreadable file loudly and starts from the seed instead of throwing', () => {
    writeFileSync(join(dir, 'read-marks.json'), '{"a": "x"');
    warn.mockClear();
    const { store } = rig({ a: 6 }, { dataDir: dir });
    expect(store.get('a')).toBe(6);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('writes nothing for a change that moved no mark', () => {
    const { store } = rig({ a: 5 }, { dataDir: dir });
    rmSync(join(dir, 'read-marks.json'));
    store.markRead(['a']);
    expect(existsSync(join(dir, 'read-marks.json'))).toBe(false);
  });

  it('marks thousands of chats in one write and one change', () => {
    const chats = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`c${i}`, 1]));
    const { store, changes } = rig(chats, { dataDir: dir });
    for (const id of Object.keys(chats)) chats[id] = 2;
    expect(store.markRead(Object.keys(chats))).toHaveLength(20_000);
    expect(changes).toHaveLength(1);
  });

  it('survives a handler that throws', () => {
    const { store, chats } = rig({ a: 1 });
    store.onChange(() => {
      throw new Error('boom');
    });
    chats['a'] = 2;
    expect(store.markRead(['a'])).toEqual(['a']);
  });
});
