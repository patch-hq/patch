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
import {
  legacyAccept,
  legacyCall,
  legacyCalls,
  legacyEnd,
  legacyRing,
} from '../src/call-legacy.js';
import { VoiceCallEvent, VoiceCallsEvent } from '../src/events.js';
import { CallCommandEvent } from '../src/call-model.js';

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

describe('older builds ringing', () => {
  const ringing = record({
    state: 'ringing',
    surfaceId: null,
    surfaceKind: null,
    sessionId: null,
    message: 'hi',
  });

  it('are asked to ring when a call first rings', () => {
    expect(legacyRing(undefined, ringing)).toEqual({
      type: 'chat.call_request',
      callId: 'c1',
      chatId: 'chat-1',
      message: 'hi',
    });
    expect(legacyRing(ringing, { ...ringing, rev: 2 })).toBeNull();
  });

  it('are told who answered, or that it was missed', () => {
    const held = record({ state: 'connecting', surfaceId: 'phone-1', rev: 2 });
    expect(legacyRing(ringing, held)).toEqual({
      type: 'chat.call_winner',
      callId: 'c1',
      acceptedSurfaceId: 'phone-1',
    });
    expect(legacyRing(ringing, { ...ringing, state: 'ended', rev: 2 })).toEqual({
      type: 'chat.call_timeout',
      callId: 'c1',
    });
    expect(legacyRing(record(), record({ rev: 2, state: 'ended' }))).toBeNull();
  });

  it('answer with chat.call_response, and only an accept is a command', () => {
    expect(
      legacyAccept({ type: 'chat.call_response', callId: 'c1', response: 'accept' }),
    ).toMatchObject({
      op: 'accept',
      callId: 'c1',
    });
    expect(
      legacyAccept({ type: 'chat.call_response', callId: 'c1', response: 'decline' }),
    ).toBeNull();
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

describe('older builds', () => {
  it('see a held call as a voice.call carrying the call id, in the shape they parse', () => {
    const event = legacyCall(record());
    expect(VoiceCallEvent.parse(event)).toMatchObject({ sessionId: 'c1', active: true });
  });

  it('see a paused or ended call as not in progress, and a ringing one not at all', () => {
    expect(legacyCall(record({ state: 'paused' }))?.active).toBe(false);
    expect(legacyCall(record({ state: 'ended' }))?.active).toBe(false);
    expect(legacyCall(record({ state: 'ringing', surfaceId: null, surfaceKind: null }))).toBeNull();
  });

  it('are sent only the calls in progress in a snapshot', () => {
    const event = legacyCalls([record(), record({ callId: 'p', state: 'paused' })]);
    expect(VoiceCallsEvent.parse(event).calls.map((c) => c.sessionId)).toEqual(['c1']);
  });

  it('end a call by its id or by the session they dialled, as an end command', () => {
    const records = [record()];
    const req = {
      type: 'voice.end_call_request' as const,
      chatId: 'chat-1',
      requestId: 'r',
      sessionId: 'c1',
    };
    expect(CallCommandEvent.parse(legacyEnd(req, records))).toMatchObject({
      op: 'end',
      callId: 'c1',
    });
    expect(legacyEnd({ ...req, sessionId: 'sess-1' }, records)?.callId).toBe('c1');
    expect(legacyEnd({ ...req, sessionId: 'nope' }, records)).toBeNull();
  });
});
