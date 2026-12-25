// What the server-run queue and the server-held log added to the wire must not
// break a reader that predates it (spec/03 § Forward compatibility): surfaces
// tolerate an unknown FIELD and an unknown event TYPE, but a value outside a
// known enum is refused as malformed, so a new meaning must ride on a field.

import { describe, it, expect } from 'vitest';
import { decode, decodeCompat, type WireEvent } from '../src/index.js';

describe('a message taken in at a tool boundary', () => {
  const taken: WireEvent = {
    type: 'chat.dequeued',
    chatId: 'c1',
    localId: 'L1',
    reason: 'running',
    delivered: true,
  };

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
  it('a frame type an older reader lacks is dropped, not refused', () => {
    for (const type of ['server.queue_mode', 'host.stage']) {
      const result = decodeCompat(JSON.stringify({ type: `${type}.future`, chatId: 'c1' }));
      expect(result.ok).toBe(false);
    }
  });
});

describe('turn control: what the server states about the turn and the queue', () => {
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
