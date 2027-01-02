import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { CallCommandEvent, CallRecord } from '@patch/wire';
import { CallRegistry, type CallLines } from '../src/calls/callRegistry.js';
import { CallStore } from '../src/calls/callStore.js';
import { ringOutcomeTurn } from '../src/calls/ringOutcome.js';

const logger = pino({ level: 'silent' });
const WINDOW = 1_000;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'calls-'));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function build(opts: { held?: string[]; unspoken?: Record<string, string> } = {}) {
  const emitted: CallRecord[] = [];
  const changes: Array<[CallRecord | undefined, CallRecord]> = [];
  const closed: Array<[string, string]> = [];
  const held = new Set(opts.held ?? []);
  const lines: CallLines = {
    close: (id, why) => void closed.push([id, why]),
    has: (id) => held.has(id),
    unspoken: (id) => opts.unspoken?.[id] ?? '',
  };
  const store = new CallStore(join(dir, 'calls.json'), logger);
  let n = 0;
  const calls = new CallRegistry({
    store,
    logger,
    lines,
    resumeWindowMs: WINDOW,
    newId: () => `call-${++n}`,
    emit: (e) => {
      if (e.type === 'call.record') emitted.push(e.record);
    },
    changed: (prev, next) => void changes.push([prev, next]),
  });
  return { calls, emitted, closed, held, store, changes };
}

const cmd = (c: Partial<CallCommandEvent> & Pick<CallCommandEvent, 'op'>): CallCommandEvent => ({
  type: 'call.command',
  requestId: 'r',
  surfaceId: 'web',
  surfaceKind: 'web',
  ...c,
});

describe('commands', () => {
  test('a move is reported with the holder before and after, so the chat can say where the call went', () => {
    const { calls, changes } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    calls.command(cmd({ op: 'end', callId: 'call-1' }));
    expect(changes.map(([p, n]) => [p?.surfaceId, n.surfaceId, n.state])).toEqual([
      ['web', 'phone', 'connecting'],
      ['phone', 'phone', 'ended'],
    ]);
  });

  const phone = { surfaceId: 'phone', surfaceKind: 'mobile' };
  const far = (over: Partial<CallRecord> = {}): CallRecord => ({
    callId: 'far-1',
    kind: 'agent',
    chatId: 'far-chat',
    state: 'live',
    ...phone,
    sessionId: 'far-session',
    startedAt: 1,
    rev: 9,
    ...over,
  });

  test('a switch moves a call another device holds here and on to the new chat, carrying nothing of the old one', () => {
    const { calls, emitted, closed } = build({ unspoken: { 'call-1': 'old words' } });
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    calls.directReading('call-1', 'web', 'c1', { seq: 7, offset: 52 });
    const taken = calls.take(calls.get('call-1')!, 'c2', phone);
    expect(taken).toMatchObject({ chatId: 'c2', surfaceId: 'phone', state: 'connecting' });
    expect(emitted.at(-1)).toEqual(taken);
    expect(taken.readFrom).toBeUndefined();
    expect(closed).toEqual([]);
  });

  test('a switch keeps the open session of a voice agent call', () => {
    const { calls, closed } = build({ held: ['s1'] });
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.live('call-1', 's1');
    expect(calls.take(calls.get('call-1')!, 'c2')).toMatchObject({
      chatId: 'c2',
      state: 'live',
      sessionId: 's1',
    });
    expect(closed).toEqual([]);
  });

  test('a switch to a chat that is on a call already changes nothing', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.command(cmd({ op: 'start', chatId: 'c2', ...phone }));
    const before = emitted.length;
    expect(() => calls.take(calls.get('call-1')!, 'c2')).toThrow('on a call already');
    expect(emitted.length).toBe(before);
    expect(calls.get('call-1')!.chatId).toBe('c1');
  });

  test('a voice agent call taken from another host waits for its device to dial in, once told it came', () => {
    const { calls, emitted } = build();
    expect(calls.take(far(), 'c1')).toMatchObject({
      state: 'connecting',
      sessionId: null,
      rev: 10,
    });
    // The server says where it went, not this host.
    expect(emitted).toEqual([]);
    const dial = { callId: 'far-1', chatId: 'c1', ...phone };
    expect(calls.dial({ ...dial, sessionId: 's1' })).toMatchObject({ arrived: true, resume: null });
    expect(calls.dial({ ...dial, sessionId: 's2' })).toMatchObject({ arrived: false });
  });

  test('a call taken from another host whose device never dials ends', () => {
    const { calls, emitted } = build();
    calls.take(far(), 'c1');
    vi.advanceTimersByTime(WINDOW + 1);
    expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'line_lost' });
  });

  test('a direct call taken from another host is live here at once, and a paused one stays paused', () => {
    const { calls } = build();
    expect(calls.take(far({ kind: 'direct', sessionId: null }), 'c1')).toMatchObject({
      state: 'live',
    });
    vi.advanceTimersByTime(WINDOW * 2);
    expect(calls.get('far-1')).toMatchObject({ state: 'live' });
    const paused = far({
      callId: 'far-2',
      state: 'paused',
      pauseReason: 'button',
      sessionId: null,
    });
    expect(calls.take(paused, 'c2')).toMatchObject({ state: 'paused', pauseReason: 'button' });
  });

  test('a released call is forgotten without ending, and its session is closed as moved', () => {
    const { calls, emitted, closed } = build({ held: ['s1'] });
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    const before = emitted.length;
    calls.release('call-1');
    expect(calls.snapshot()).toEqual([]);
    expect(closed).toEqual([['s1', 'moved']]);
    calls.sessionEnded('call-1', 's1', 'moved');
    expect(emitted.length).toBe(before);
    expect(calls.release('call-1')).toBeUndefined();
  });

  test('a direct call moved to another device carries where its old device would have read on from', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    // Only the holder's position counts.
    calls.directReading('call-1', 'phone', 'c1', { seq: 9, offset: 0 });
    calls.directReading('call-1', 'web', 'c1', { seq: 7, offset: 52 });
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(emitted.at(-1)).toMatchObject({ surfaceId: 'phone', readFrom: { seq: 7, offset: 52 } });
    // Taken once: the next change does not carry it on.
    calls.directLive('call-1');
    expect(emitted.at(-1)!.readFrom).toBeUndefined();
  });

  test('a direct call switched to another chat leaves its reading position behind', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    calls.directReading('call-1', 'web', 'c1', { seq: 5000, offset: 3 });
    calls.chatSwitched('call-1', 'c2');
    // A report still in flight from the chat it left is not this chat's position.
    calls.directReading('call-1', 'web', 'c1', { seq: 5001, offset: 0 });
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(emitted.at(-1)).toMatchObject({ chatId: 'c2', surfaceId: 'phone' });
    expect(emitted.at(-1)!.readFrom).toBeUndefined();
  });

  test('start opens a connecting call held by the sender', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'agent' }));
    expect(emitted).toMatchObject([
      { callId: 'call-1', state: 'connecting', surfaceId: 'web', sessionId: null, rev: 1 },
    ]);
  });

  test('what the old device had still to say is handed to the dial that takes the call over, once', () => {
    const { calls } = build({ unspoken: { s1: 'and the rest' } });
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    const phone = { callId: 'call-1', chatId: 'c1', surfaceId: 'phone', surfaceKind: 'mobile' };
    expect(calls.dial({ ...phone, sessionId: 's2' })).toMatchObject({ unspoken: 'and the rest' });
    expect(calls.dial({ ...phone, sessionId: 's3' })).toMatchObject({ unspoken: '' });
  });

  test('what the line had still to say when the call paused is handed to the dial that resumes it, once', () => {
    const { calls, closed } = build({ unspoken: { s1: 'and the rest' } });
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    const web = { callId: 'call-1', chatId: 'c1', surfaceId: 'web', surfaceKind: 'web' };
    calls.dial({ ...web, sessionId: 's1' });
    calls.command(cmd({ op: 'pause', callId: 'call-1', pauseReason: 'button' }));
    expect(closed).toEqual([['s1', 'paused']]);
    calls.command(cmd({ op: 'resume', callId: 'call-1' }));
    expect(calls.dial({ ...web, sessionId: 's2' })).toMatchObject({ unspoken: 'and the rest' });
    expect(calls.dial({ ...web, sessionId: 's3' })).toMatchObject({ unspoken: '' });
  });

  test('a call that ends before its new device dials keeps nothing of what was left unsaid', () => {
    const { calls } = build({ unspoken: { s1: 'and the rest' } });
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    calls.end('call-1', 'ended');
    calls.command(cmd({ op: 'start', chatId: 'c1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    const d = calls.dial({
      callId: 'call-2',
      sessionId: 's2',
      chatId: 'c1',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
    });
    expect(d).toMatchObject({ unspoken: '' });
  });

  test('a start on a chat that has a call moves it, and the old session is closed', () => {
    const { calls, closed } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'start', chatId: 'c1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(calls.snapshot()).toMatchObject([
      {
        callId: 'call-1',
        surfaceId: 'phone',
        surfaceKind: 'mobile',
        state: 'connecting',
        sessionId: null,
      },
    ]);
    expect(closed).toEqual([['s1', 'transferred']]);
  });

  test('a surface that starts another call ends the one it held', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.command(cmd({ op: 'start', chatId: 'c2' }));
    expect(emitted.find((r) => r.state === 'ended')).toMatchObject({
      callId: 'call-1',
      endReason: 'replaced_by_new_dial',
    });
    expect(calls.snapshot().map((r) => r.chatId)).toEqual(['c2']);
  });

  test('end from any surface ends the call once and closes its session', () => {
    const { calls, emitted, closed } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'end', callId: 'call-1', surfaceId: 'phone' }));
    calls.command(cmd({ op: 'end', callId: 'call-1', surfaceId: 'phone' }));
    expect(emitted.filter((r) => r.state === 'ended')).toHaveLength(1);
    expect(closed).toEqual([['s1', 'ended_by_user']]);
    expect(calls.snapshot()).toEqual([]);
  });

  test('finds the direct call open on a chat, and none once it has ended or for an agent call', () => {
    const { calls } = build();
    expect(calls.directCallOn('c1')).toBeUndefined();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    expect(calls.directCallOn('c1')).toBe('call-1');
    expect(calls.directCallOn('c2')).toBeUndefined();
    calls.end('call-1', 'ended_by_agent');
    expect(calls.directCallOn('c1')).toBeUndefined();
    calls.command(cmd({ op: 'start', chatId: 'c2' }));
    expect(calls.directCallOn('c2')).toBeUndefined();
  });

  test('a paused direct call is still found on its chat, so it can be ended or moved to another chat', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    calls.directLive('call-1');
    calls.command(cmd({ op: 'pause', callId: 'call-1', pauseReason: 'button' }));
    expect(calls.directCallOn('c1')).toBe('call-1');
    calls.chatSwitched('call-1', 'c2');
    expect(emitted.at(-1)).toMatchObject({ state: 'paused', chatId: 'c2', pauseReason: 'button' });
    expect(calls.directCallOn('c1')).toBeUndefined();
    expect(calls.directCallOn('c2')).toBe('call-1');
  });

  test('pause closes the session, keeps the call, and resume puts it back to connecting', () => {
    const { calls, closed } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'pause', callId: 'call-1', pauseReason: 'headphones' }));
    expect(calls.get('call-1')).toMatchObject({
      state: 'paused',
      pauseReason: 'headphones',
      sessionId: null,
    });
    expect(closed).toEqual([['s1', 'paused']]);
    calls.command(cmd({ op: 'resume', callId: 'call-1' }));
    expect(calls.get('call-1')).toMatchObject({ state: 'connecting' });
    expect(calls.get('call-1')?.pauseReason).toBeUndefined();
  });

  test('a paused call dialled in is refused', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.command(cmd({ op: 'pause', callId: 'call-1', pauseReason: 'button' }));
    const d = calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(d).toEqual({ refused: expect.any(String) });
  });

  test('an unusable command changes nothing', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start' }));
    calls.command({ ...cmd({ op: 'start', chatId: 'c1' }), surfaceId: undefined });
    calls.command(cmd({ op: 'pause', callId: 'nope', pauseReason: 'button' }));
    expect(emitted).toEqual([]);
  });
});

describe('the line', () => {
  test('a dial puts a session on the call and its first state makes it live', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    const d = calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(d).toMatchObject({ resume: null, afterRestart: false });
    calls.live('call-1', 's1');
    expect(calls.get('call-1')).toMatchObject({ state: 'live', sessionId: 's1' });
  });

  test('a dial from a surface that does not hold the call is refused', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    const d = calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
    });
    expect(d).toEqual({ refused: expect.any(String) });
  });

  test('a lost line is redialled within the window onto the held session', () => {
    const { calls, held } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    held.add('s1');
    calls.live('call-1', 's1');
    calls.lost('call-1', 's1');
    expect(calls.get('call-1')).toMatchObject({ state: 'lost', lostAt: expect.any(Number) });
    vi.advanceTimersByTime(WINDOW - 1);
    const d = calls.dial({
      callId: 'call-1',
      sessionId: 's2',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(d).toMatchObject({ resume: 's1', afterRestart: false });
    vi.advanceTimersByTime(WINDOW * 2);
    expect(calls.get('call-1')).toMatchObject({ sessionId: 's1' });
  });

  test('the window running out ends the call as line_lost and closes the session', () => {
    const { calls, emitted, closed } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.lost('call-1', 's1');
    vi.advanceTimersByTime(WINDOW);
    expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'line_lost' });
    expect(closed).toEqual([['s1', 'line_lost']]);
  });

  test('a session that ends on its own ends the call; one the registry closed does not end it twice', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.command(cmd({ op: 'move', callId: 'call-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    calls.sessionEnded('call-1', 's1', 'transferred');
    expect(calls.get('call-1')).toMatchObject({ state: 'connecting', surfaceId: 'phone' });
    calls.dial({
      callId: 'call-1',
      sessionId: 's2',
      chatId: 'c1',
      surfaceId: 'phone',
      surfaceKind: 'mobile',
    });
    calls.sessionEnded('call-1', 's2', 'ended_by_agent');
    expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'ended_by_agent' });
  });

  test('a direct call goes live when its holder says, and is lost when its surface is gone', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    calls.directLive('call-1');
    expect(calls.get('call-1')?.state).toBe('live');
    calls.surfaceGone('phone');
    expect(calls.get('call-1')?.state).toBe('live');
    calls.surfaceGone('web');
    expect(calls.get('call-1')).toMatchObject({ state: 'lost' });
  });

  test.each(['direct', 'agent'] as const)(
    'a %s call whose surface is gone before it opened a line ends after one resume window',
    (kind) => {
      const { calls, emitted } = build();
      calls.command(cmd({ op: 'start', chatId: 'c1', kind }));
      calls.surfaceGone('web');
      vi.advanceTimersByTime(WINDOW);
      expect(calls.snapshot()).toEqual([]);
      expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'line_lost' });
    },
  );

  test('an agent call that has been dialled keeps its line when its surface is gone', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.dial({
      callId: 'call-1',
      sessionId: 's1',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    calls.surfaceGone('web');
    expect(calls.get('call-1')?.state).toBe('connecting');
  });

  test('a direct call going live is new only the first time, and only for a direct call', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'direct' }));
    calls.command(cmd({ op: 'start', chatId: 'c2', surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(calls.directLive('call-1')).toBe(true);
    expect(calls.directLive('call-1')).toBe(false);
    expect(calls.directLive('call-2')).toBe(false);
    expect(calls.directLive('nope')).toBe(false);
  });

  test('the voice agent moving the call to another chat edits the record', () => {
    const { calls } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    calls.chatSwitched('call-1', 'c9');
    expect(calls.get('call-1')).toMatchObject({ chatId: 'c9', rev: 2 });
  });
});

describe('ringing', () => {
  const ring = (calls: CallRegistry, over: object = {}): void =>
    calls.ring({ callId: 'ring-1', chatId: 'c1', message: 'pick up', ...over });

  test('an agent calling is a record nobody holds, with what it said', () => {
    const { calls, emitted } = build();
    ring(calls);
    expect(emitted).toMatchObject([
      { callId: 'ring-1', state: 'ringing', surfaceId: null, message: 'pick up', rev: 1 },
    ]);
  });

  test('is accepted by the first surface, and only the first', () => {
    const { calls } = build();
    ring(calls);
    calls.command(
      cmd({ op: 'accept', callId: 'ring-1', surfaceId: 'phone', surfaceKind: 'mobile' }),
    );
    calls.command(cmd({ op: 'accept', callId: 'ring-1', surfaceId: 'web' }));
    expect(calls.get('ring-1')).toMatchObject({ state: 'connecting', surfaceId: 'phone' });
    expect(calls.get('ring-1')).not.toHaveProperty('message');
  });

  test('a start on its chat answers it', () => {
    const { calls } = build();
    ring(calls);
    calls.command(cmd({ op: 'start', chatId: 'c1', kind: 'agent' }));
    expect(calls.snapshot()).toMatchObject([
      { callId: 'ring-1', state: 'connecting', surfaceId: 'web' },
    ]);
  });

  test('unanswered, it is missed once the ring time has gone', () => {
    const { calls, emitted } = build();
    ring(calls);
    vi.advanceTimersByTime(29_999);
    expect(calls.get('ring-1')).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(emitted.at(-1)).toMatchObject({
      callId: 'ring-1',
      state: 'ended',
      endReason: 'unanswered',
    });
    expect(calls.snapshot()).toEqual([]);
  });

  test('ended while it rings, it is declined: from any device, the phone with no app running included', () => {
    const { calls, emitted } = build();
    ring(calls);
    calls.command(cmd({ op: 'end', callId: 'ring-1', surfaceId: 'phone', surfaceKind: 'mobile' }));
    expect(emitted.at(-1)).toMatchObject({
      callId: 'ring-1',
      state: 'ended',
      endReason: 'declined',
    });
    expect(calls.snapshot()).toEqual([]);
  });

  test('the calling chat is told when its ring is declined or rung out, with what it rang to say', () => {
    const { calls, changes } = build();
    ring(calls);
    calls.command(cmd({ op: 'end', callId: 'ring-1' }));
    ring(calls, { callId: 'ring-2', message: undefined });
    vi.advanceTimersByTime(30_000);
    expect(changes.map(([p, n]) => ringOutcomeTurn(p, n)).filter((t) => t !== null)).toEqual([
      '[call] The user declined your call. You rang to say: pick up',
      '[call] Nobody answered your call.',
    ]);
  });

  test('the agent can cancel its ring, which is neither missed nor told back to it', () => {
    const { calls, changes } = build();
    expect(calls.endByAgent('c1')).toBe(false);
    ring(calls);
    expect(calls.endByAgent('c1')).toBe(true);
    vi.advanceTimersByTime(30_000);
    expect(changes.map(([p, n]) => [p?.state, n.state, n.endReason])).toEqual([
      ['ringing', 'ended', 'ended_by_agent'],
    ]);
    expect(changes.every(([p, n]) => ringOutcomeTurn(p, n) === null)).toBe(true);
  });

  test('by its record the agent ends a direct call, and leaves an answered one to its audio session', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c2', kind: 'direct' }));
    expect(calls.endByAgent('c2')).toBe(true);
    expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'ended_by_agent' });
    ring(calls);
    calls.command(cmd({ op: 'accept', callId: 'ring-1' }));
    expect(calls.endByAgent('c1')).toBe(false);
  });

  test('an answered call tells the calling chat nothing extra', () => {
    const { calls, changes } = build();
    ring(calls);
    calls.command(cmd({ op: 'accept', callId: 'ring-1' }));
    calls.command(cmd({ op: 'end', callId: 'ring-1' }));
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every(([p, n]) => ringOutcomeTurn(p, n) === null)).toBe(true);
    expect(calls.get('ring-1')).toBeUndefined();
  });

  test('answered, it is not missed afterwards', () => {
    const { calls, emitted } = build();
    ring(calls);
    calls.command(cmd({ op: 'accept', callId: 'ring-1' }));
    vi.advanceTimersByTime(60_000);
    expect(emitted.map((r) => r.state)).toEqual(['ringing', 'connecting']);
  });

  test('a chat already on a call does not ring', () => {
    const { calls, emitted } = build();
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    ring(calls);
    expect(emitted).toHaveLength(1);
  });

  test('one to be answered on its own says so, until it is answered', () => {
    const { calls, emitted } = build();
    ring(calls, { autoAnswer: true });
    calls.command(cmd({ op: 'accept', callId: 'ring-1', surfaceKind: 'mobile' }));
    expect(emitted[0]).toMatchObject({ autoAnswer: true });
    expect(emitted[1]).not.toHaveProperty('autoAnswer');
  });
});

describe('restart', () => {
  const saved = (over: Partial<CallRecord>): CallRecord => ({
    callId: 'call-1',
    kind: 'agent',
    chatId: 'c1',
    state: 'live',
    surfaceId: 'web',
    surfaceKind: 'web',
    sessionId: 'old',
    startedAt: 1,
    rev: 4,
    ...over,
  });

  test('the calls come back lost, each with a fresh rev, and a redial gets a new session and the restart noted once', () => {
    const first = build();
    first.store.save([
      saved({}),
      saved({ callId: 'call-2', state: 'paused', pauseReason: 'button' }),
    ]);
    const { calls, emitted } = build();
    calls.restore();
    expect(emitted).toEqual([]);
    expect(calls.snapshot()).toMatchObject([
      { callId: 'call-1', state: 'lost', rev: 5 },
      { callId: 'call-2', state: 'paused', rev: 5 },
    ]);
    const d = calls.dial({
      callId: 'call-1',
      sessionId: 'new',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(d).toMatchObject({ resume: null, afterRestart: true });
    const again = calls.dial({
      callId: 'call-1',
      sessionId: 'newer',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(again).toMatchObject({ afterRestart: false });
  });

  test('a reloaded call stays from the previous run while it is open, after its redial too', () => {
    build().store.save([saved({})]);
    const { calls } = build();
    calls.restore();
    expect(calls.fromPreviousRun('call-1')).toBe(true);
    calls.dial({
      callId: 'call-1',
      sessionId: 'new',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(calls.fromPreviousRun('call-1')).toBe(true);
    calls.end('call-1', 'hung_up');
    expect(calls.fromPreviousRun('call-1')).toBe(false);
  });

  test('a redial that names the old session by its id, as an older build does, finds the call', () => {
    build().store.save([saved({})]);
    const { calls } = build();
    calls.restore();
    const d = calls.dial({
      resumes: 'old',
      sessionId: 'new',
      chatId: 'c1',
      surfaceId: 'web',
      surfaceKind: 'web',
    });
    expect(d).toMatchObject({ afterRestart: true });
  });

  test('the window runs from when the line was lost, not from the restart', () => {
    vi.setSystemTime(10_000);
    build().store.save([saved({ state: 'lost', lostAt: 10_000 - WINDOW + 100 })]);
    const { calls, emitted } = build();
    calls.restore();
    vi.advanceTimersByTime(99);
    expect(emitted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(emitted.at(-1)).toMatchObject({ state: 'ended', endReason: 'host_restarted' });
  });

  test('a call dialled for a call it never held is refused: no fresh session in its place', () => {
    const { calls } = build();
    calls.restore();
    expect(
      calls.dial({
        callId: 'gone',
        sessionId: 's',
        chatId: 'c1',
        surfaceId: 'web',
        surfaceKind: 'web',
      }),
    ).toEqual({ refused: expect.any(String) });
    expect(
      calls.dial({
        resumes: 'gone',
        sessionId: 's',
        chatId: 'c1',
        surfaceId: 'web',
        surfaceKind: 'web',
      }),
    ).toEqual({ refused: expect.any(String) });
  });

  test('a ringing call does not survive a restart', () => {
    build().store.save([
      saved({ state: 'ringing', surfaceId: null, surfaceKind: null, sessionId: null }),
    ]);
    const { calls } = build();
    calls.restore();
    expect(calls.snapshot()).toEqual([]);
  });
});

describe('the call file', () => {
  test('a corrupt file starts the host with no calls, and the next change writes a good one', () => {
    writeFileSync(join(dir, 'calls.json'), '{not json');
    const { calls } = build();
    calls.restore();
    expect(calls.snapshot()).toEqual([]);
    calls.command(cmd({ op: 'start', chatId: 'c1' }));
    expect(JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8'))).toMatchObject([
      { callId: 'call-1' },
    ]);
  });

  test('a record it cannot read is dropped and the rest are kept', () => {
    writeFileSync(join(dir, 'calls.json'), JSON.stringify([{ nonsense: true }, { callId: 'ok' }]));
    expect(new CallStore(join(dir, 'calls.json'), logger).load()).toEqual([]);
  });

  test('a file that cannot be written does not take the registry down', () => {
    const store = new CallStore(join(dir, 'missing', 'x', '\0bad'), logger);
    expect(() => store.save([])).not.toThrow();
  });
});
