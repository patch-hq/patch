import { describe, expect, test } from 'vitest';
import {
  FEED_CATCH_UP_REQUEST_ID,
  FEED_LAST_SCREEN_REQUEST_ID,
  HistoryLedger,
  isDurable,
  type ChatHistoryEvent,
} from '../src/index.js';

const entries = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({
    type: 'chat.message',
    seq: from + i,
  }));

const page = (
  requestId: string,
  from: number,
  to: number,
  more: boolean,
  through: number,
  chatId = 'c',
): ChatHistoryEvent => ({
  type: 'chat.history',
  requestId,
  chatId,
  entries: entries(from, to),
  more,
  through,
  pending: [],
  queued: [],
});

const lastScreen = (
  ledger: HistoryLedger,
  from: number,
  through: number,
  more: boolean,
  chatId = 'c',
) => {
  const request = ledger.forward(chatId)!;
  ledger.answered(page(request.requestId, from, through, more, through, chatId));
};

describe('isDurable', () => {
  test('integer seq of at least 0 only', () => {
    expect(isDurable({ type: 'chat.message', seq: 0 })).toBe(true);
    expect(isDurable({ type: 'chat.message_delta', messageSeq: 4 })).toBe(false);
    expect(isDurable({ type: 'x', seq: -1 })).toBe(false);
    expect(isDurable({ type: 'x', seq: 1.5 })).toBe(false);
    expect(isDurable({ type: 'x' })).toBe(false);
  });
});

describe('HistoryLedger', () => {
  test('live entries alone never make a span; forward asks for the last screen and learns there is older', () => {
    const ledger = new HistoryLedger();
    ledger.live('c', 50);
    expect(ledger.span('c')).toBeUndefined();
    const request = ledger.forward('c')!;
    expect(request).toMatchObject({ chatId: 'c', limit: 100 });
    expect(request.after).toBeUndefined();
    expect(ledger.hasOlder('c')).toBe(false);
    ledger.answered(page(request.requestId, 51, 150, true, 150));
    expect(ledger.span('c')).toEqual({ first: 51, last: 150, atStart: false });
    expect(ledger.hasOlder('c')).toBe(true);
  });

  test('is waiting from an ask until its page is answered, and not after the socket closes', () => {
    const ledger = new HistoryLedger();
    expect(ledger.waiting).toBe(false);
    const request = ledger.forward('c')!;
    expect(ledger.waiting).toBe(true);
    ledger.answered(page(request.requestId, 0, 10, false, 10));
    expect(ledger.waiting).toBe(false);
    ledger.forward('d');
    ledger.socketClosed();
    expect(ledger.waiting).toBe(false);
  });

  test('a gap: held 0-100, watch dropped, live 245 ignored, forward asks after 100', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, 100, false);
    ledger.dropWatch();
    ledger.live('c', 245);
    expect(ledger.cursor('c')).toBe(100);
    const request = ledger.forward('c')!;
    expect(request).toMatchObject({ after: 100, limit: 500 });
    ledger.answered(page(request.requestId, 101, 250, false, 250));
    expect(ledger.span('c')).toEqual({ first: 0, last: 250, atStart: true });
  });

  test('level live entries extend the span; stale and unwatched ones do not', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, 10, false);
    ledger.live('c', 11);
    ledger.live('c', 5);
    ledger.live('other', 3);
    expect(ledger.span('c')).toEqual({ first: 0, last: 11, atStart: true });
    expect(ledger.span('other')).toBeUndefined();
  });

  test('nothing changes when not level (live events, socket closed)', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 10, atStart: true });
    ledger.live('c', 11);
    expect(ledger.cursor('c')).toBe(10);
    lastScreen(ledger, 0, 10, false);
    ledger.socketClosed();
    ledger.live('c', 12);
    expect(ledger.cursor('c')).toBe(10);
  });

  test('restore merges an overlap, and a disjoint newer last screen wins', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 100, atStart: true });
    ledger.restore('c', { first: 80, last: 200, atStart: false });
    expect(ledger.span('c')).toEqual({ first: 0, last: 200, atStart: true });
    ledger.answered(page(FEED_LAST_SCREEN_REQUEST_ID, 501, 600, true, 600));
    expect(ledger.span('c')).toEqual({ first: 501, last: 600, atStart: false });
  });

  test('a last screen overlapping the held span merges with it', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 100, atStart: true });
    ledger.answered(page(FEED_LAST_SCREEN_REQUEST_ID, 51, 150, true, 150));
    expect(ledger.span('c')).toEqual({ first: 0, last: 150, atStart: true });
  });

  test('an empty chat is level and atStart; its first live entry extends it', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, -1, false);
    expect(ledger.cursor('c')).toBe(-1);
    expect(ledger.hasOlder('c')).toBe(false);
    ledger.live('c', 0);
    expect(ledger.span('c')).toEqual({ first: 0, last: 0, atStart: true });
  });

  test('forward chain pages until no more, then goes level', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    const first = ledger.forward('c')!;
    expect(ledger.forward('c')).toBeNull();
    const second = ledger.answered(page(first.requestId, 10, 509, true, 1200))!;
    expect(second).toMatchObject({ after: 509, limit: 500 });
    expect(ledger.forward('c')).toBeNull();
    ledger.live('c', 600);
    expect(ledger.cursor('c')).toBe(509);
    const third = ledger.answered(page(second.requestId, 510, 1009, true, 1200))!;
    expect(ledger.answered(page(third.requestId, 1010, 1200, false, 1200))).toBeNull();
    ledger.live('c', 1201);
    expect(ledger.cursor('c')).toBe(1201);
  });

  test('forward with no entries and no more sets last to through', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    const request = ledger.forward('c')!;
    ledger.answered(page(request.requestId, 1, 0, false, 9));
    expect(ledger.cursor('c')).toBe(9);
    ledger.live('c', 10);
    expect(ledger.cursor('c')).toBe(10);
  });

  test('force asks again while one is outstanding', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    const a = ledger.forward('c')!;
    const b = ledger.forward('c', { force: true })!;
    expect(b.requestId).not.toBe(a.requestId);
  });

  test('reset removes the span and a late answer is ignored', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, 10, false);
    const request = ledger.forward('c', { force: true })!;
    ledger.reset('c');
    expect(ledger.span('c')).toBeUndefined();
    ledger.live('c', 11);
    expect(ledger.answered(page(request.requestId, 11, 20, false, 20))).toBeNull();
    expect(ledger.span('c')).toBeUndefined();
    expect(ledger.forward('c')!.after).toBeUndefined();
  });

  test('a demoted ask extends the span but does not make it level', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    const request = ledger.forward('c')!;
    ledger.dropWatch();
    ledger.answered(page(request.requestId, 10, 19, false, 19));
    expect(ledger.cursor('c')).toBe(19);
    ledger.live('c', 20);
    expect(ledger.cursor('c')).toBe(19);
  });

  test('dropWatch keeps the chats named', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, 5, false, 'a');
    lastScreen(ledger, 0, 5, false, 'b');
    ledger.dropWatch(new Set(['a']));
    ledger.live('a', 6);
    ledger.live('b', 6);
    expect([ledger.cursor('a'), ledger.cursor('b')]).toEqual([6, 5]);
  });

  test('an unfollowed feed ask does not block a later forward', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    ledger.noteFollow(['c']);
    expect(ledger.forward('c')).toBeNull();
    ledger.dropWatch();
    expect(ledger.forward('c')).not.toBeNull();
  });

  test('feed answers are classified by request id, asked or not', () => {
    const ledger = new HistoryLedger();
    ledger.noteFollow(['c']);
    ledger.answered(page(FEED_LAST_SCREEN_REQUEST_ID, 20, 30, true, 30));
    expect(ledger.span('c')).toEqual({ first: 20, last: 30, atStart: false });
    expect(ledger.forward('c')).toBeNull();
    expect(ledger.earlier('c')).toMatchObject({ before: 20 });
    const catchUp = new HistoryLedger();
    catchUp.restore('d', { first: 0, last: 4, atStart: true });
    catchUp.answered(page(FEED_CATCH_UP_REQUEST_ID, 5, 9, false, 9, 'd'));
    catchUp.live('d', 10);
    expect(catchUp.cursor('d')).toBe(10);
    expect(catchUp.cursor('zzz')).toBe(-1);
  });

  test('earlier pages backwards, one at a time, until the start', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 101, 200, true);
    const request = ledger.earlier('c')!;
    expect(request).toMatchObject({ before: 101, limit: 100 });
    expect(ledger.loadingEarlier('c')).toBe(true);
    expect(ledger.earlier('c')).toBeNull();
    ledger.answered(page(request.requestId, 51, 100, true, 200));
    expect(ledger.loadingEarlier('c')).toBe(false);
    expect(ledger.span('c')).toEqual({ first: 51, last: 200, atStart: false });
    const last = ledger.earlier('c')!;
    ledger.answered(page(last.requestId, 0, 50, false, 200));
    expect(ledger.span('c')).toEqual({ first: 0, last: 200, atStart: true });
    expect(ledger.earlier('c')).toBeNull();
    expect(ledger.hasOlder('c')).toBe(false);
  });

  test('trimmed raises first and forgets atStart', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 0, 100, false);
    ledger.trimmed('c', 39);
    expect(ledger.span('c')).toEqual({ first: 40, last: 100, atStart: false });
    ledger.trimmed('c', 10);
    expect(ledger.span('c')!.first).toBe(40);
    expect(ledger.hasOlder('c')).toBe(true);
  });

  test('seed is read lazily, once, and not again after reset', () => {
    const asked: string[] = [];
    const ledger = new HistoryLedger({
      seed: (chatId) => (asked.push(chatId), { first: 5, last: 9, atStart: false }),
    });
    expect(asked).toEqual([]);
    expect(ledger.cursor('c')).toBe(9);
    ledger.cursor('c');
    expect(asked).toEqual(['c']);
    ledger.reset('c');
    expect(ledger.span('c')).toBeUndefined();
  });

  test('subscribers are told of changes and can leave', () => {
    const ledger = new HistoryLedger();
    let calls = 0;
    const off = ledger.subscribe(() => calls++);
    ledger.restore('c', { first: 0, last: 1, atStart: true });
    expect(calls).toBe(1);
    off();
    ledger.restore('c', { first: 0, last: 2, atStart: true });
    expect(calls).toBe(1);
  });

  test('scale: 100k entries paged backwards touch only each page', () => {
    const ledger = new HistoryLedger();
    const total = 100_000;
    lastScreen(ledger, total - 100, total - 1, true);
    for (let first = total - 100; first > 0; first -= 100) {
      const request = ledger.earlier('c')!;
      expect(request.before).toBe(first);
      ledger.answered(page(request.requestId, first - 100, first - 1, first - 100 > 0, total - 1));
    }
    expect(ledger.span('c')).toEqual({ first: 0, last: total - 1, atStart: true });
    expect(ledger.earlier('c')).toBeNull();
  });

  test('a level chat is not asked again unless forced', () => {
    const ledger = new HistoryLedger();
    lastScreen(ledger, 100, 199, true);
    expect(ledger.forward('c')).toBeNull();
    expect(ledger.forward('c', { force: true })).toMatchObject({ after: 199 });
    ledger.socketClosed();
    expect(ledger.forward('c')).toMatchObject({ after: 199 });
  });

  test('abandon frees the chat for a new ask and keeps what is held', () => {
    const ledger = new HistoryLedger();
    ledger.restore('c', { first: 0, last: 9, atStart: true });
    ledger.forward('c');
    expect(ledger.forward('c')).toBeNull();
    ledger.abandon('c');
    expect(ledger.span('c')).toEqual({ first: 0, last: 9, atStart: true });
    expect(ledger.forward('c')).toMatchObject({ after: 9 });
  });
});
