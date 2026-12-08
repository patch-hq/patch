// lib/transcriptCache.ts — the on-phone mirror of each chat's durable events.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { __clearAllMmkv } from './stubs/mmkv';
import type { Span } from '@patch/wire';
import { store } from '../src/lib/credential';
import {
  MAX_CACHED_CHATS,
  MAX_CACHED_EVENTS,
  TAIL_COMPACT_AT,
  dropTranscript,
  setBranch,
  __resetPendingForTests,
  heldChatIds,
  heldSpan,
  loadTranscript,
  pruneTranscripts,
  saveEvents,
  saveResolution,
} from '../src/lib/transcriptCache';

const ev = (chatId: string, seq: number): unknown => ({
  type: 'chat.message',
  chatId,
  seq,
  role: 'assistant',
  content: `m${seq}`,
});

const spans = new Map<string, Span>();

/** Save and let the coalescing timer write it out; the span grows to cover everything saved. */
function save(chatId: string, ...seqs: number[]): void {
  const held = spans.get(chatId);
  const span = {
    first: Math.min(held?.first ?? Infinity, ...seqs),
    last: Math.max(held?.last ?? -1, ...seqs),
    atStart: true,
  };
  spans.set(chatId, span);
  saveEvents(
    chatId,
    seqs.map((s) => ev(chatId, s)),
    span,
  );
  vi.advanceTimersByTime(1000);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  __clearAllMmkv();
  __resetPendingForTests();
  spans.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('transcriptCache', () => {
  it('keeps the answer to a cached question, which carries no seq, across a restart', () => {
    saveEvents('q', [{ type: 'chat.permission_request', chatId: 'q', seq: 645, requestId: 'r1' }], {
      first: 645,
      last: 645,
      atStart: false,
    });
    vi.advanceTimersByTime(1000);
    saveResolution('q', 'r1', 'approve', { Library: 'Luxon' });
    saveResolution('q', 'r1', 'approve', { Library: 'Luxon' });
    __resetPendingForTests();
    expect(loadTranscript('q')!.resolutions).toEqual({
      r1: [{ decision: 'approve', answers: { Library: 'Luxon' } }],
    });
  });

  it('writes an answer that lands before its request was flushed', () => {
    saveEvents('q2', [{ type: 'chat.permission_request', chatId: 'q2', seq: 1, requestId: 'r' }], {
      first: 1,
      last: 1,
      atStart: true,
    });
    saveResolution('q2', 'r', 'deny');
    expect(loadTranscript('q2')!.resolutions).toEqual({ r: [{ decision: 'deny' }] });
  });

  it('ignores an answer for a chat it holds nothing for', () => {
    saveResolution('nobody', 'r', 'approve');
    expect(loadTranscript('nobody')).toBeNull();
  });

  it('holds what was saved, oldest first, without duplicating a re-delivery', () => {
    save('a', 1, 2, 3);
    save('a', 3, 4);
    expect((loadTranscript('a')!.events as { seq: number }[]).map((e) => e.seq)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it('keeps only the most recently used chats', () => {
    for (let i = 0; i < MAX_CACHED_CHATS + 1; i++) {
      vi.advanceTimersByTime(10_000);
      save(`c${i}`, 1);
    }
    expect(loadTranscript('c0')).toBeNull();
    expect(loadTranscript('c1')).not.toBeNull();
  });

  it('a chat that is receiving live events is recent: it is not the one evicted', () => {
    for (let i = 0; i < MAX_CACHED_CHATS; i++) {
      vi.advanceTimersByTime(10_000);
      save(`c${i}`, 1, 2);
    }
    // c0 is the least recently OPENED, but a live event lands for it in the
    // same flush that a brand-new chat arrives.
    vi.advanceTimersByTime(10_000);
    saveEvents('c0', [ev('c0', 3)], { first: 1, last: 3, atStart: true });
    saveEvents('new', [ev('new', 1)], { first: 1, last: 1, atStart: true });
    vi.advanceTimersByTime(1000);

    const c0 = loadTranscript('c0');
    expect(c0).not.toBeNull();
    expect((c0!.events as { seq: number }[]).map((e) => e.seq)).toEqual([1, 2, 3]);
    // The chat nobody touched is the one that went.
    expect(loadTranscript('c1')).toBeNull();
  });

  it('reports the held span without parsing the transcript, null for an unheld chat', () => {
    expect(heldSpan('none')).toBeNull();
    save('h', 0, 1, 4);
    const parse = vi.spyOn(JSON, 'parse');
    expect(heldSpan('h')).toEqual({ first: 0, last: 4, atStart: true });
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
  });

  it('a chat with no span holds nothing: it is dropped, to be fetched again once', () => {
    store().set(
      'patch.transcript.v1.legacy',
      JSON.stringify({ branchId: null, events: [ev('legacy', 3)], resolutions: {} }),
    );
    expect(loadTranscript('legacy')).toBeNull();
    expect(store().getString('patch.transcript.v1.legacy')).toBeUndefined();
  });

  it('keeps only the events inside the span', () => {
    save('s', 1, 2, 3, 4, 5);
    saveEvents('s', [ev('s', 9)], { first: 1, last: 5, atStart: true });
    saveEvents('s', [ev('s', 6)], { first: 3, last: 6, atStart: false });
    vi.advanceTimersByTime(1000);
    const held = loadTranscript('s')!;
    expect(held.span).toEqual({ first: 3, last: 6, atStart: false });
    expect(held.events.map((e) => (e as { seq: number }).seq)).toEqual([3, 4, 5, 6]);
  });

  it('a flush writes the newest span with the events gathered so far', () => {
    saveEvents('p', [ev('p', 1)], { first: 1, last: 1, atStart: true });
    saveEvents('p', [ev('p', 2)], { first: 1, last: 2, atStart: true });
    vi.advanceTimersByTime(1000);
    expect(heldSpan('p')).toEqual({ first: 1, last: 2, atStart: true });
    expect(loadTranscript('p')!.events).toHaveLength(2);
  });

  it('prunes chats the roster no longer lists', () => {
    save('keep', 0);
    save('drop', 0);
    pruneTranscripts(new Set(['keep']));
    expect(loadTranscript('drop')).toBeNull();
    expect(loadTranscript('keep')).not.toBeNull();
    expect([...heldChatIds()]).toEqual(['keep']);
  });

  it('a prune also drops events still waiting to be written for a pruned chat', () => {
    save('drop', 0);
    saveEvents('drop', [ev('drop', 1)], { first: 0, last: 1, atStart: true });
    pruneTranscripts(new Set());
    vi.advanceTimersByTime(1000);
    expect(loadTranscript('drop')).toBeNull();
  });

  it('a prune clears the sync marks an earlier build kept', () => {
    store().set('patch.transcript.synced.v1', JSON.stringify({ old: 1 }));
    pruneTranscripts(new Set());
    expect(store().getString('patch.transcript.synced.v1')).toBeUndefined();
  });
});

describe('the tail and the span', () => {
  describe('live events go to a tail beside the blob', () => {
    const blobKey = (c: string): string => `patch.transcript.v1.${c}`;
    const tailKey = (c: string): string => `patch.transcript.tail.v1.${c}`;

    it('does not rewrite the blob for a live event once one is held', () => {
      save('t', ...Array.from({ length: 100 }, (_, i) => i));
      const blob = store().getString(blobKey('t'));
      save('t', 100);
      save('t', 101);
      expect(store().getString(blobKey('t'))).toBe(blob);
      expect(JSON.parse(store().getString(tailKey('t'))!)).toHaveLength(2);
      expect(
        loadTranscript('t')!
          .events.map((e) => (e as { seq: number }).seq)
          .slice(-3),
      ).toEqual([99, 100, 101]);
      expect(heldSpan('t')).toEqual({ first: 0, last: 101, atStart: true });
    });

    it('a re-delivered event in the tail replaces the held one rather than doubling it', () => {
      save('r', 1, 2, 3);
      saveEvents('r', [{ ...(ev('r', 2) as object), content: 'edited' }], {
        first: 1,
        last: 3,
        atStart: true,
      });
      vi.advanceTimersByTime(1000);
      const events = loadTranscript('r')!.events as { seq: number; content: string }[];
      expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
      expect(events[1]!.content).toBe('edited');
    });

    it('folds the tail into the blob once it grows, still keeping the newest events', () => {
      save('f', ...Array.from({ length: MAX_CACHED_EVENTS }, (_, i) => i));
      for (let i = 0; i < TAIL_COMPACT_AT; i++) save('f', MAX_CACHED_EVENTS + i);
      expect(store().getString(tailKey('f'))).toBeUndefined();
      const events = loadTranscript('f')!.events as { seq: number }[];
      expect(events).toHaveLength(MAX_CACHED_EVENTS);
      expect(events[events.length - 1]!.seq).toBe(MAX_CACHED_EVENTS + TAIL_COMPACT_AT - 1);
      expect(heldSpan('f')).toEqual({
        first: TAIL_COMPACT_AT,
        last: MAX_CACHED_EVENTS + TAIL_COMPACT_AT - 1,
        atStart: false,
      });
    });

    it('drops the tail with the chat', () => {
      save('d', 1);
      save('d', 2);
      dropTranscript('d');
      expect(store().getString(tailKey('d'))).toBeUndefined();
      expect(loadTranscript('d')).toBeNull();
    });

    it('an unreadable tail drops the whole chat, so it is refetched', () => {
      save('u', 1);
      save('u', 2);
      store().set(tailKey('u'), '{not json');
      expect(loadTranscript('u')).toBeNull();
      expect(heldSpan('u')).toBeNull();
    });

    it('keeps tail events when the branch or an answer rewrites the blob', () => {
      save('b', 1);
      save('b', 2);
      setBranch('b', 'br1');
      expect(store().getString(tailKey('b'))).toBeUndefined();
      expect(loadTranscript('b')!.events).toHaveLength(2);
      expect(loadTranscript('b')!.branchId).toBe('br1');
    });
  });
});
