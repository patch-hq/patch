import { describe, expect, it } from 'vitest';
import {
  CallController,
  CallSurface,
  QuietPause,
  callFacts,
  startAgentLine,
  type CallStore,
  type IncomingCall,
} from '../src/call-controller.js';
import type { CallRequest } from '../src/call-command.js';
import type { CallLineClock } from '../src/call-line.js';
import {
  EMPTY_CALL_SET,
  applyCallRecord,
  replaceCallSet,
  type CallRecord,
} from '../src/call-model.js';

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'c1',
  kind: 'agent',
  chatId: 'chat',
  state: 'live',
  surfaceId: 'me',
  surfaceKind: 'mobile',
  sessionId: null,
  startedAt: 1,
  rev: 1,
  ...over,
});

class FakeClock implements CallLineClock {
  t = 0;
  timers = new Map<number, { at: number; fn: () => void }>();
  private n = 0;
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number) {
    this.timers.set(++this.n, { at: this.t + ms, fn });
    return this.n;
  }
  clearTimeout(h: unknown) {
    this.timers.delete(h as number);
  }
  advance(ms: number) {
    this.t += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.t) {
        this.timers.delete(id);
        timer.fn();
      }
    }
  }
}

function rig() {
  const sent: CallRequest[] = [];
  const ended: string[] = [];
  const refused = { count: 0 };
  const withdrawn = { count: 0 };
  const store: CallStore = {
    calls: EMPTY_CALL_SET,
    incomingCall: null,
    setIncoming(call: IncomingCall | null) {
      store.incomingCall = call;
    },
    applyCallRecord(r) {
      store.calls = applyCallRecord(store.calls, r);
    },
    setCallSet(rs) {
      store.calls = replaceCallSet(store.calls, rs);
    },
    markCallEnded(id) {
      ended.push(id);
    },
    callRefused() {
      refused.count++;
    },
  };
  const surface = new CallSurface({
    surfaceId: () => 'me',
    surfaceKind: () => 'mobile',
    store: () => store,
    commands: { request: (r) => sent.push(r), withdrawStart: () => withdrawn.count++ },
  });
  return { store, surface, sent, ended, refused, withdrawn };
}

describe('CallSurface', () => {
  const ringing = record({ state: 'ringing', surfaceId: null, surfaceKind: null });
  const theirs = record({ surfaceId: 'you', state: 'connecting', rev: 2 });

  it.each([
    ['its record says so', { record: theirs }],
    ['the whole set says so', { records: [theirs] }],
    ['it is over and gone from the set', { records: [] }],
    ['it ended first', { record: { ...ringing, state: 'ended' as const, rev: 2 } }],
  ])('an answered ring another device got is not waited on: %s', (_how, event) => {
    const { surface, refused } = rig();
    surface.apply({ record: ringing });
    surface.request({ op: 'accept', callId: 'c1' });
    surface.apply({ record: record({ callId: 'c2', surfaceId: 'you' }) });
    surface.apply({ records: [ringing] });
    expect(refused.count).toBe(0);
    surface.apply(event);
    surface.apply(event);
    expect(refused.count).toBe(1);
  });

  it('answering a call already known to be on another device is refused at once', () => {
    const { surface, refused } = rig();
    surface.apply({ record: theirs });
    surface.request({ op: 'accept', callId: 'c1' });
    expect(refused.count).toBe(1);
  });

  it('an answer the host gives to this surface is not refused', () => {
    const { surface, refused } = rig();
    surface.apply({ record: ringing });
    surface.request({ op: 'accept', callId: 'c1' });
    surface.apply({ record: record({ state: 'connecting', rev: 2 }) });
    surface.apply({ record: record({ surfaceId: 'you', rev: 3 }) });
    expect(refused.count).toBe(0);
  });

  it.each([
    ['a record', (r: CallRecord) => ({ record: r })],
    ['the whole set', (r: CallRecord) => ({ records: [r] })],
  ])(
    'a call given up while it was placed is ended, not joined, when it comes late in %s',
    (_how, as) => {
      const { store, surface, sent, refused, withdrawn } = rig();
      surface.request({ op: 'start', chatId: 'chat', kind: 'direct' });
      surface.giveUpStart();
      expect([refused.count, withdrawn.count]).toEqual([1, 1]);
      surface.apply(as(record({ state: 'connecting' })));
      expect(surface.held()).toBeUndefined();
      expect(sent.at(-1)).toEqual({ op: 'end', callId: 'c1' });
      // The next call is this surface's as ever.
      surface.request({ op: 'start', chatId: 'chat', kind: 'direct' });
      surface.apply(as(record({ callId: 'c9', state: 'connecting' })));
      expect(store.calls.calls['c9']).toBeDefined();
      expect(surface.held()?.callId).toBe('c9');
    },
  );

  it('ends, pauses and resumes the call this surface holds, and nothing else', () => {
    const { store, surface, sent, ended } = rig();
    surface.apply({ record: record() });
    surface.apply({ record: record({ callId: 'c2', chatId: 'other', surfaceId: 'you' }) });
    expect(surface.pause('button')).toBe(true);
    surface.resume();
    surface.endHeld();
    expect(sent).toEqual([
      { op: 'pause', callId: 'c1', pauseReason: 'button' },
      { op: 'resume', callId: 'c1' },
      { op: 'end', callId: 'c1' },
    ]);
    expect(ended).toEqual(['c1']);
    store.calls = applyCallRecord(store.calls, record({ state: 'paused', rev: 2 }));
    expect(surface.pause('button')).toBe(false);
    surface.resume();
    expect(sent.at(-1)).toEqual({ op: 'resume', callId: 'c1' });
  });

  it("a pause closes the line on the press, before the host answers, and the host's pause changes nothing", () => {
    const { store, surface } = rig();
    surface.apply({ record: record({ kind: 'direct', rev: 4 }) });
    let line: { callId: string } | null = { callId: 'c1' };
    const hungUp: number[] = [];
    const controller = new CallController(
      {
        line: () => line,
        dial: () => {
          throw new Error('a paused call is not dialled');
        },
        hangUp: () => {
          hungUp.push(1);
          line = null;
        },
        reannounce: () => {},
        follow: () => {},
      },
      () => 'me',
    );
    surface.pause('button');
    controller.update(store.calls);
    expect(hungUp).toHaveLength(1);
    expect(surface.held()).toMatchObject({ state: 'paused', pauseReason: 'button', rev: 5 });
    surface.apply({
      record: record({ kind: 'direct', state: 'paused', pauseReason: 'button', rev: 5 }),
    });
    controller.update(store.calls);
    expect(hungUp).toHaveLength(1);
  });

  it('switchTo carries the call this surface holds, or one another surface holds, on to the chat', () => {
    const { surface, sent } = rig();
    surface.apply({ record: record() });
    expect(surface.switchTo('chat')).toBe(false);
    expect(surface.switchTo('other')).toBe(true);
    expect(sent).toEqual([{ op: 'move', callId: 'c1', chatId: 'other' }]);
    const elsewhere = rig();
    elsewhere.surface.apply({ record: record({ surfaceId: 'you' }) });
    expect(elsewhere.surface.switchTo('other')).toBe(true);
    expect(elsewhere.sent).toEqual([{ op: 'move', callId: 'c1', chatId: 'other' }]);
  });

  it('switchTo asks nothing when there is no live call, or the call is paused', () => {
    const none = rig();
    expect(none.surface.switchTo('chat')).toBe(false);
    const paused = rig();
    paused.surface.apply({ record: record({ state: 'paused' }) });
    expect(paused.surface.switchTo('other')).toBe(false);
    expect(paused.sent).toEqual([]);
  });

  it('reports a call taken from it, and a call that has started ringing for it', () => {
    const { surface, store, sent } = rig();
    expect(surface.apply({ record: record() })).toEqual({ lostCall: false, rang: false });
    expect(surface.apply({ record: record({ surfaceId: 'you', rev: 2 }) }).lostCall).toBe(true);
    const ring = record({ callId: 'r', state: 'ringing', surfaceId: null, surfaceKind: null });
    expect(surface.apply({ records: [ring] })).toEqual({ lostCall: false, rang: true });
    expect(store.incomingCall?.callId).toBe('r');
    surface.decline('r');
    expect(store.incomingCall).toBeNull();
    // Declined here is declined everywhere: the host ends the ring and tells the agent.
    expect(sent).toEqual([{ op: 'end', callId: 'r' }]);
    expect(surface.apply({ record: { ...ring, rev: 2 } }).rang).toBe(false);
  });
});

describe('QuietPause', () => {
  const quiet = (over: Partial<ConstructorParameters<typeof QuietPause>[0]> = {}) => {
    const clock = new FakeClock();
    const paused: number[] = [];
    const q = new QuietPause({
      clock,
      minutes: () => 2,
      counts: () => true,
      speaking: () => false,
      pause: () => paused.push(clock.t),
      ...over,
    });
    return { clock, paused, q };
  };

  it('pauses after the quiet minutes, restarted by every word', () => {
    const { clock, paused, q } = quiet();
    q.heard();
    clock.advance(90_000);
    q.heard();
    clock.advance(90_000);
    expect(paused).toEqual([]);
    clock.advance(30_000);
    expect(paused).toEqual([210_000]);
  });

  it('waits out a reply still playing, and is off when it is set off or the call does not count', () => {
    let speaking = true;
    const { clock, paused, q } = quiet({ speaking: () => speaking });
    q.heard();
    clock.advance(120_000);
    speaking = false;
    expect(paused).toEqual([]);
    clock.advance(120_000);
    expect(paused).toHaveLength(1);
    for (const off of [{ minutes: () => 0 }, { counts: () => false }]) {
      const r = quiet(off);
      r.q.heard();
      r.clock.advance(10 * 60_000);
      expect(r.paused).toEqual([]);
    }
  });
});

describe('callFacts', () => {
  it('reads connecting, reconnecting and paused from the record', () => {
    expect(callFacts(record({ state: 'lost' }), false).reconnecting).toBe(true);
    expect(callFacts(record({ state: 'connecting' }), true)).toMatchObject({
      connecting: true,
      reconnecting: true,
    });
    expect(callFacts(record({ state: 'live' }), true).reconnecting).toBe(false);
    expect(callFacts(record({ state: 'paused' }), false).paused).toBe('button');
  });
});

describe('startAgentLine', () => {
  function line() {
    const { surface, sent } = rig();
    const clock = new FakeClock();
    const log: string[] = [];
    const heard: number[] = [];
    const started = startAgentLine(
      record({ state: 'connecting' }),
      { callReason: 'why', onLive: () => log.push('onLive') },
      {
        clock,
        surface,
        quiet: { heard: () => heard.push(1), clear: () => undefined } as never,
        store: () => ({
          setCallReconnecting: (on) => log.push(`reconnecting ${on}`),
          setCallPhase: (p) => log.push(`phase ${p}`),
          setCallCost: () => undefined,
        }),
        chatNow: () => 'switched',
        open: (_l, attempt, chatId, reason) => log.push(`open ${attempt} ${chatId} ${reason}`),
        close: (attempt) => log.push(`close ${attempt}`),
        send: () => true,
        sound: (name) => log.push(`sound ${name}`),
        lineDown: () => log.push('down'),
        failed: (why) => log.push(`failed ${why}`),
      },
    );
    return { started, log, heard, sent };
  }

  it('opens the first attempt on the chat the call is on now, with the reason, and goes live once', () => {
    const { started, log, heard } = line();
    expect(log).toEqual(['open 1 switched why']);
    started.dialled(1, 's1');
    started.acked(1, 's1');
    expect(log.slice(1)).toEqual(['reconnecting false', 'sound connected', 'onLive']);
    expect(heard).toHaveLength(1);
  });

  it('a line that drops takes its session down and shows connecting again', () => {
    const { started, log } = line();
    started.dialled(1, 's1');
    started.acked(1, 's1');
    log.length = 0;
    started.lost(1, 'connection_closed', 'dropped');
    expect(log).toEqual(['reconnecting true', 'down', 'phase connecting']);
  });

  it('a failure is said and sounded, not hidden', () => {
    const { started, log } = line();
    started.fail(1, 'boom');
    expect(log.slice(1)).toEqual(['failed boom', 'sound failed']);
  });
});
