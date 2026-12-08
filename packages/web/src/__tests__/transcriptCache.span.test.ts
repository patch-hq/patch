// The cache holds a chat as the span the device holds, never as events beside a gap.

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  __resetCacheForTests,
  loadTranscript,
  saveEvents,
  setBranch,
} from '../lib/transcriptCache.js';

const msg = (seq: number) => ({
  type: 'chat.message',
  chatId: 'a',
  seq,
  role: 'user',
  content: 'x',
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  __resetCacheForTests();
});

describe('transcript cache span', () => {
  it('returns the span and only the events inside it', async () => {
    await saveEvents('a', [msg(3), msg(4), msg(5), msg(9)], { first: 3, last: 5, atStart: false });
    const t = await loadTranscript('a');
    expect(t?.span).toEqual({ first: 3, last: 5, atStart: false });
    expect(t?.events.map((e) => (e as { seq: number }).seq)).toEqual([3, 4, 5]);
  });

  it('drops cached events that a new, disjoint span no longer joins', async () => {
    await saveEvents('a', [msg(0), msg(1)], { first: 0, last: 1, atStart: true });
    await saveEvents('a', [msg(40), msg(41)], { first: 40, last: 41, atStart: false });
    const t = await loadTranscript('a');
    expect(t?.events.map((e) => (e as { seq: number }).seq)).toEqual([40, 41]);
  });

  it('counts a chat cached without a span as nothing held', async () => {
    await setBranch('a', 'b0');
    expect(await loadTranscript('a')).toBeNull();
  });

  it('keeps the span when the branch is recorded', async () => {
    await saveEvents('a', [msg(0)], { first: 0, last: 0, atStart: true });
    await setBranch('a', 'b0');
    const t = await loadTranscript('a');
    expect(t?.branchId).toBe('b0');
    expect(t?.span).toEqual({ first: 0, last: 0, atStart: true });
  });
});
