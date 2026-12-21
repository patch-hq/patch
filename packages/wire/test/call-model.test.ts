import { describe, expect, it } from 'vitest';
import {
  EMPTY_CALL_SET,
  applyCallRecord,
  callOnChat,
  canTransition,
  heldBy,
  ringingFor,
  replaceCallSet,
  type CallRecord,
  type CallState,
} from '../src/call-model.js';

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'c1',
  kind: 'agent',
  chatId: 'chat-1',
  state: 'live',
  surfaceId: 's1',
  surfaceKind: 'web',
  sessionId: 'sess-1',
  startedAt: 1,
  rev: 1,
  ...over,
});

describe('the call set', () => {
  it('keeps the newest rev of a call', () => {
    let set = applyCallRecord(EMPTY_CALL_SET, record({ rev: 2, state: 'paused' }));
    set = applyCallRecord(set, record({ rev: 1, state: 'live' }));
    expect(set.calls.c1?.state).toBe('paused');
    set = applyCallRecord(set, record({ rev: 3, surfaceId: 's2' }));
    expect(set.calls.c1?.surfaceId).toBe('s2');
  });

  it('removes an ended call and does not let a late record bring it back', () => {
    let set = applyCallRecord(EMPTY_CALL_SET, record({ rev: 2 }));
    set = applyCallRecord(set, record({ rev: 3, state: 'ended', endReason: 'ended_by_user' }));
    expect(set.calls).toEqual({});
    expect(applyCallRecord(set, record({ rev: 2 })).calls).toEqual({});
    expect(applyCallRecord(set, record({ rev: 4 })).calls.c1).toBeDefined();
  });

  it('remembers only the last ended calls', () => {
    let set = EMPTY_CALL_SET;
    for (let i = 0; i < 150; i++)
      set = applyCallRecord(set, record({ callId: `c${i}`, state: 'ended', rev: 1 }));
    expect(Object.keys(set.ended)).toHaveLength(100);
  });

  it('a snapshot replaces the set, drops calls it omits and keeps ended calls ended', () => {
    let set = applyCallRecord(EMPTY_CALL_SET, record({ callId: 'a' }));
    set = applyCallRecord(set, record({ callId: 'gone', state: 'ended', rev: 5 }));
    const next = replaceCallSet(set, [record({ callId: 'b' }), record({ callId: 'gone', rev: 4 })]);
    expect(Object.keys(next.calls)).toEqual(['b']);
  });

  it('selects by chat, holder and ringing', () => {
    const set = replaceCallSet(EMPTY_CALL_SET, [
      record({ callId: 'a', chatId: 'x', surfaceId: 's1' }),
      record({
        callId: 'b',
        chatId: 'y',
        surfaceId: null,
        surfaceKind: null,
        state: 'ringing',
        sessionId: null,
      }),
    ]);
    expect(callOnChat(set, 'x')?.callId).toBe('a');
    expect(callOnChat(set, 'z')).toBeUndefined();
    expect(heldBy(set, 's1').map((r) => r.callId)).toEqual(['a']);
    expect(ringingFor(set, 'mobile').map((r) => r.callId)).toEqual(['b']);
  });

  it('rings the phone and desktop, never a browser, and a call to answer on its own only the phone', () => {
    const ringing = (callId: string, over: Partial<CallRecord> = {}): CallRecord =>
      record({
        callId,
        state: 'ringing',
        surfaceId: null,
        surfaceKind: null,
        sessionId: null,
        ...over,
      });
    const set = replaceCallSet(EMPTY_CALL_SET, [ringing('a'), ringing('b', { autoAnswer: true })]);
    const rings = (kind: string): string[] => ringingFor(set, kind).map((r) => r.callId);
    expect(rings('mobile')).toEqual(['a', 'b']);
    expect(rings('desktop')).toEqual(['a']);
    expect(rings('web')).toEqual([]);
  });
});

describe('transitions', () => {
  const allowed: Array<[CallState, CallState]> = [
    ['ringing', 'connecting'],
    ['connecting', 'live'],
    ['live', 'connecting'],
    ['live', 'lost'],
    ['lost', 'live'],
    ['live', 'paused'],
    ['paused', 'connecting'],
    ['lost', 'ended'],
  ];
  it.each(allowed)('%s → %s', (from, to) => expect(canTransition(from, to)).toBe(true));

  it('an ended call goes nowhere and a ringing call cannot be live before it is held', () => {
    expect(canTransition('ended', 'live')).toBe(false);
    expect(canTransition('ringing', 'live')).toBe(false);
  });
});
