// What the server-run queue and the server-held log added to the wire must not
// break a reader that predates it (spec/03 § Forward compatibility): surfaces
// tolerate an unknown FIELD and an unknown event TYPE, but a value outside a
// known enum is refused as malformed, so a new meaning must ride on a field.

import { describe, it, expect } from 'vitest';
import { decode, decodeCompat, encode, type WireEvent } from '../src/index.js';

describe('a message taken in at a tool boundary', () => {
  const taken: WireEvent = {
    type: 'chat.dequeued',
    chatId: 'c1',
    localId: 'L1',
    reason: 'running',
    delivered: true,
  };

  it('is an ordinary running dequeue plus one optional flag', () => {
    expect(decode(encode(taken))).toEqual(taken);
    const without = { type: 'chat.dequeued', chatId: 'c1', localId: 'L1', reason: 'running' };
    expect(decode(JSON.stringify(without))).toEqual(without);
  });

  it('does not add a value to the reason enum, which an older surface would refuse', () => {
    const asNewReason = JSON.stringify({ ...taken, reason: 'delivered', delivered: undefined });
    expect(() => decode(asNewReason)).toThrow();
  });

  it('is tolerated by a reader that has never heard of the flag', () => {
    // The old reader's schema is this one without `delivered`: an unknown key on a known event.
    const result = decodeCompat(JSON.stringify({ ...taken, somethingNewer: true }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.tolerated).toEqual(['chat.dequeued.somethingNewer']);
  });
});

describe('what a newer server adds to frames an older host or surface reads', () => {
  it('chat.state carries lastSeq as an optional field', () => {
    const base = {
      type: 'chat.state',
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'auto',
      folder: '/w',
      lastUpdated: 1,
    };
    expect(decode(JSON.stringify(base)).type).toBe('chat.state');
    expect(decode(JSON.stringify({ ...base, lastSeq: 9 })).type).toBe('chat.state');
  });

  it('a frame type an older reader lacks is dropped, not refused', () => {
    for (const type of ['server.queue_mode', 'patch.queue_pull.request', 'host.manager_handover']) {
      const result = decodeCompat(JSON.stringify({ type: `${type}.future`, chatId: 'c1' }));
      expect(result.ok).toBe(false);
    }
  });

  it('a user message taken in mid-turn is a plain message with one optional flag', () => {
    const message = {
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'hi',
      seq: 3,
    };
    expect(decode(JSON.stringify(message)).type).toBe('chat.message');
    expect(decode(JSON.stringify({ ...message, midTurn: true })).type).toBe('chat.message');
  });
});

describe('turn control: what the server states about the turn and the queue', () => {
  const chatState = {
    type: 'chat.state',
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'auto',
    folder: '/w',
    lastUpdated: 1,
    chatStatus: { state: 'waiting_for_user', since: 1, reason: 'permission' },
  };

  it('chatStatus carries lastEnd, waitingOn and messageEffect as optional fields', () => {
    expect(decode(JSON.stringify(chatState)).type).toBe('chat.state');
    const full = {
      ...chatState,
      chatStatus: {
        ...chatState.chatStatus,
        lastEnd: { turnId: 't1', cause: 'interrupted' },
        waitingOn: 'handoff',
        messageEffect: 'cancels',
      },
    };
    expect(decode(JSON.stringify(full))).toEqual(full);
  });

  it('chat.queued carries delivery as an optional field', () => {
    const queued = { type: 'chat.queued', chatId: 'c1', localId: 'L1', message: 'hi', queueSeq: 1 };
    expect(decode(JSON.stringify(queued)).type).toBe('chat.queued');
    for (const when of ['tool', 'turn', 'held', 'stuck']) {
      const withDelivery = { ...queued, delivery: { when, since: 5 } };
      expect(decode(JSON.stringify(withDelivery))).toEqual(withDelivery);
    }
    const held = { ...queued, delivery: { when: 'held', reason: 'approval', since: 5 } };
    expect(decode(JSON.stringify(held))).toEqual(held);
  });

  it('a queue refusal is a new event type: an older reader drops it, not refuses it', () => {
    const refused = {
      type: 'chat.queue_refused',
      chatId: 'c1',
      localId: 'L1',
      action: 'unqueue',
      reason: 'unknown',
    };
    expect(decode(JSON.stringify(refused))).toEqual(refused);
    expect(() => decode(JSON.stringify({ ...refused, reason: 'nope' }))).toThrow();
  });
});
