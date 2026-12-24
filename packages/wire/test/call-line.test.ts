// The line under a call (spec/07 § A dropped call comes back, § Call logs),
// driven on a fake clock.

import { describe, expect, test, beforeEach } from 'vitest';
import {
  CALL_ACK_TIMEOUT_MS,
  CALL_RESUME_DELAYS_MS,
  CallLine,
  type CallLineClock,
  type CallLinePhase,
  type CallLineSurface,
} from '../src/call-line.js';
import {
  CALL_LOG_MAX_ENTRIES,
  CALL_RESUME_WINDOW_MS,
  HEARTBEAT_LOST_AFTER_MS,
  heartbeatEcho,
  type LiveCallCost,
  type AudioCallLogEvent,
  type AudioHeartbeatEvent,
} from '../src/audio.js';

class FakeClock implements CallLineClock {
  t = 1_000_000;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers.delete(h as number);
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, v]) => v.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = end;
  }
  pending(): number {
    return this.timers.size;
  }
}

class Surface implements CallLineSurface {
  dials: Array<{ attempt: number; resumes: string | null }> = [];
  hungUp: number[] = [];
  sent: Array<{ attempt: number; frame: AudioHeartbeatEvent | AudioCallLogEvent }> = [];
  phases: Array<{ next: CallLinePhase; prev: CallLinePhase; reason?: string }> = [];
  open = true;
  contacts: boolean[] = [];
  moves = 0;
  moving(): void {
    this.moves += 1;
  }
  costs: LiveCallCost[] = [];
  contact(heard: boolean): void {
    this.contacts.push(heard);
  }
  cost(cost: LiveCallCost): void {
    this.costs.push(cost);
  }
  dial(attempt: number, resumes: string | null): void {
    this.dials.push({ attempt, resumes });
  }
  hangUp(attempt: number): void {
    this.hungUp.push(attempt);
  }
  send(attempt: number, frame: AudioHeartbeatEvent | AudioCallLogEvent): boolean {
    if (!this.open) return false;
    this.sent.push({ attempt, frame });
    return true;
  }
  phase(next: CallLinePhase, prev: CallLinePhase, reason?: string): void {
    this.phases.push(reason === undefined ? { next, prev } : { next, prev, reason });
  }
  logs(): AudioCallLogEvent[] {
    return this.sent.map((s) => s.frame).filter((f) => f.type === 'audio.call_log');
  }
  echoes(): AudioHeartbeatEvent[] {
    return this.sent.map((s) => s.frame).filter((f) => f.type === 'audio.heartbeat');
  }
}

let clock: FakeClock;
let surface: Surface;
let line: CallLine;

function hb(n: number, sessionId = 's1', rttMs?: number): AudioHeartbeatEvent {
  return { type: 'audio.heartbeat', sessionId, n, ...(rttMs !== undefined ? { rttMs } : {}) };
}

/** Place the call and bring it live on session `s1`. */
function live(): void {
  line.start();
  line.acked(1, 's1');
}

beforeEach(() => {
  clock = new FakeClock();
  surface = new Surface();
  line = new CallLine(surface, clock);
});

describe('placing a call', () => {
  test('dials once, and is live when the host acknowledges it', () => {
    line.start();
    expect(surface.dials).toEqual([{ attempt: 1, resumes: null }]);
    expect(line.phase).toBe('connecting');
    line.acked(1, 's1');
    expect(line.phase).toBe('live');
    expect(surface.phases).toEqual([{ next: 'live', prev: 'connecting' }]);
    // A second acknowledgement changes nothing.
    line.acked(1, 's1');
    expect(surface.phases).toHaveLength(1);
  });

  test('a first dial that never connects has failed, and is not redialled', () => {
    line.start();
    line.lost(1, 'connection_closed', 'token mint failed');
    expect(line.phase).toBe('failed');
    expect(surface.phases.at(-1)).toEqual({
      next: 'failed',
      prev: 'connecting',
      reason: 'token mint failed',
    });
    clock.advance(60_000);
    expect(surface.dials).toHaveLength(1);
  });

  test('a first dial the host never answers fails after the ack timeout, and is hung up', () => {
    line.start();
    clock.advance(CALL_ACK_TIMEOUT_MS - 1);
    expect(line.phase).toBe('connecting');
    clock.advance(1);
    expect(surface.hungUp).toEqual([1]);
    expect(surface.phases.at(-1)?.reason).toBe('no answer from the host after 15s');
  });
});

describe('a dropped call comes back', () => {
  test('a live line that closes redials on the schedule, asking for its session back', () => {
    live();
    line.lost(1, 'connection_closed', 'the audio connection closed');
    expect(line.phase).toBe('reconnecting');
    clock.advance(CALL_RESUME_DELAYS_MS[0]! - 1);
    expect(surface.dials).toHaveLength(1);
    clock.advance(1);
    expect(surface.dials.at(-1)).toEqual({ attempt: 2, resumes: 's1' });
    line.acked(2, 's2');
    expect(surface.phases.map((p) => p.next)).toEqual(['live', 'reconnecting', 'live']);
    expect(surface.phases.at(-1)?.prev).toBe('reconnecting');
  });

  test('a line closed because another host runs the call now is opened there at once, not as a drop', () => {
    live();
    line.moved(1);
    expect(surface.moves).toBe(1);
    // A new session: the old host's is over, and is not this call's to end any more.
    expect(surface.dials.at(-1)).toEqual({ attempt: 2, resumes: null });
    expect(line.sessionId).toBeNull();
    expect(surface.phases.some((p) => p.next === 'reconnecting')).toBe(false);
    line.acked(2, 's2');
    expect(surface.phases.at(-1)).toMatchObject({ next: 'live', prev: 'connecting' });
    clock.advance(CALL_RESUME_WINDOW_MS);
    expect(surface.phases.at(-1)).toMatchObject({ next: 'live' });
    // Dropped after that, it resumes the new session as any line does.
    line.lost(2, 'connection_closed', 'gone');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    expect(surface.dials.at(-1)).toEqual({ attempt: 3, resumes: 's2' });
  });

  test('a moved line whose first try fails is a dropped line, and ends when the window runs out', () => {
    live();
    line.moved(1);
    line.lost(2, 'connection_closed', 'refused');
    expect(surface.phases.at(-1)).toMatchObject({ next: 'reconnecting' });
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    expect(surface.dials.at(-1)).toMatchObject({ attempt: 3 });
    clock.advance(CALL_RESUME_WINDOW_MS);
    expect(surface.phases.at(-1)).toMatchObject({ next: 'ended' });
  });

  test('a resume that fails tries again on the next delay, then keeps trying until the window runs out', () => {
    live();
    line.lost(1, 'host_unreachable', 'host gone');
    let attempt = 1;
    for (const delay of CALL_RESUME_DELAYS_MS) {
      clock.advance(delay);
      attempt += 1;
      expect(surface.dials.at(-1)).toEqual({ attempt, resumes: 's1' });
      line.lost(attempt, 'connection_closed', 'still down');
    }
    const last = CALL_RESUME_DELAYS_MS.at(-1)!;
    clock.advance(last);
    expect(surface.dials.at(-1)).toMatchObject({ resumes: 's1' });
    expect(line.phase).toBe('reconnecting');
  });

  test('a call whose resume window runs out ends, and never opens a new session', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    let attempt = 1;
    // Every attempt fails until the window is gone.
    for (let waited = 0; waited < CALL_RESUME_WINDOW_MS && line.phase === 'reconnecting'; ) {
      const delay = CALL_RESUME_DELAYS_MS[Math.min(attempt - 1, CALL_RESUME_DELAYS_MS.length - 1)]!;
      clock.advance(delay);
      waited += delay;
      if (line.phase !== 'reconnecting') break;
      attempt += 1;
      line.lost(attempt, 'connection_closed', 'still down');
    }
    clock.advance(CALL_RESUME_WINDOW_MS);
    expect(line.phase).toBe('ended');
    expect(surface.phases.at(-1)).toEqual({ next: 'ended', prev: 'reconnecting' });
    const dials = surface.dials.length;
    // Nothing more is dialled, however long it waits, and every attempt after the first resumes.
    clock.advance(10 * CALL_RESUME_WINDOW_MS);
    expect(surface.dials).toHaveLength(dials);
    expect(surface.dials.slice(1).every((d) => d.resumes === 's1')).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  test('the window running out hangs up an attempt still waiting on the host', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_WINDOW_MS - 1_000);
    line.lost(surface.dials.at(-1)!.attempt, 'connection_closed', 'still down');
    // The next attempt starts, then the window closes on it mid-dial.
    clock.advance(CALL_RESUME_DELAYS_MS.at(-1)!);
    const inFlight = surface.dials.at(-1)!.attempt;
    clock.advance(CALL_RESUME_WINDOW_MS);
    expect(line.phase).toBe('ended');
    expect(surface.hungUp).toContain(inFlight);
  });

  test('coming back before the window runs out cancels it', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.acked(2, 's1');
    for (let n = 0; n < (2 * CALL_RESUME_WINDOW_MS) / 1_000; n++) {
      line.heartbeat(2, hb(n, 's1'));
      clock.advance(1_000);
    }
    expect(line.phase).toBe('live');
  });

  test('every redial names the session the call was last live on, however many fail', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.lost(2, 'connection_closed', 'still down');
    clock.advance(CALL_RESUME_DELAYS_MS[1]!);
    expect(surface.dials.map((d) => d.resumes)).toEqual([null, 's1', 's1']);
    line.acked(3, 's3');
    line.lost(3, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    expect(surface.dials.at(-1)?.resumes).toBe('s3');
  });

  test('a redial the host never answers is hung up and tried again', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    clock.advance(CALL_ACK_TIMEOUT_MS);
    expect(surface.hungUp).toEqual([2]);
    expect(line.phase).toBe('reconnecting');
    clock.advance(CALL_RESUME_DELAYS_MS[1]!);
    expect(surface.dials.at(-1)).toEqual({ attempt: 3, resumes: 's1' });
  });

  test('the schedule starts again after the line comes back', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.lost(2, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[1]!);
    line.acked(3, 's3');
    line.lost(3, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    expect(surface.dials.at(-1)).toEqual({ attempt: 4, resumes: 's3' });
  });

  test('an attempt is lost once: a late event from it after the close is not a second drop', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    line.lost(1, 'connection_closed', 'closed');
    expect(surface.phases.filter((p) => p.next === 'reconnecting')).toHaveLength(1);
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    expect(surface.dials).toHaveLength(2);
  });

  test('events from a replaced attempt change nothing', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.acked(1, 's1');
    line.heartbeat(1, hb(1));
    line.fail(1, 'late error');
    expect(line.phase).toBe('reconnecting');
    expect(line.isCurrent(2)).toBe(true);
    expect(line.isCurrent(1)).toBe(false);
  });
});

describe('heartbeats', () => {
  test("a line that hears them stays up; the echo is the session transport's, not the line's", () => {
    live();
    for (let n = 0; n < 10; n++) {
      line.heartbeat(1, hb(n));
      clock.advance(1_000);
    }
    expect(surface.echoes()).toEqual([]);
    expect(line.phase).toBe('live');
  });

  test('the echo a session sends: the same number, no round trip', () => {
    expect(heartbeatEcho(hb(7, 's1', 40))).toEqual({
      type: 'audio.heartbeat',
      sessionId: 's1',
      n: 7,
    });
  });

  test('the cost a heartbeat carries goes to the surface, and a heartbeat without one says nothing', () => {
    live();
    line.heartbeat(1, hb(1));
    line.heartbeat(1, { ...hb(2), cost: { usd: 0.02, estimate: true } });
    expect(surface.costs).toEqual([{ usd: 0.02, estimate: true }]);
  });

  test('three seconds without one shows lost contact; the line stays up and is never hung up', () => {
    live();
    line.heartbeat(1, hb(0));
    clock.advance(HEARTBEAT_LOST_AFTER_MS - 1);
    expect(surface.contacts).toEqual([]);
    clock.advance(1);
    expect(surface.contacts).toEqual([false]);
    expect(line.phase).toBe('live');
    clock.advance(10 * 60_000);
    expect(line.phase).toBe('live');
    expect(surface.hungUp).toEqual([]);
    expect(surface.phases).toEqual([{ next: 'live', prev: 'connecting' }]);
    expect(surface.dials).toHaveLength(1);
  });

  test('a heartbeat after the silence brings contact back, on the same line', () => {
    live();
    clock.advance(HEARTBEAT_LOST_AFTER_MS);
    expect(surface.contacts).toEqual([false]);
    line.heartbeat(1, hb(0));
    expect(surface.contacts).toEqual([false, true]);
    expect(line.phase).toBe('live');
    clock.advance(HEARTBEAT_LOST_AFTER_MS);
    expect(surface.contacts).toEqual([false, true, false]);
  });

  test('silence from the acknowledgement on is shown the same way, and never ends the line', () => {
    live();
    clock.advance(HEARTBEAT_LOST_AFTER_MS);
    expect(surface.contacts).toEqual([false]);
    expect(line.phase).toBe('live');
    expect(surface.hungUp).toEqual([]);
  });

  test('reply audio is contact, and silence is only counted once the speech received has played', () => {
    live();
    line.heartbeat(1, hb(0));
    // Heartbeats go quiet while eight seconds of a reply arrive at once.
    line.replyAudio(1, 8_000);
    clock.advance(8_000 + HEARTBEAT_LOST_AFTER_MS - 1);
    expect(surface.contacts).toEqual([]);
    clock.advance(1);
    expect(surface.contacts).toEqual([false]);
  });

  test('a heartbeat while speech is still playing does not shorten the wait', () => {
    live();
    line.replyAudio(1, 6_000);
    clock.advance(1_000);
    line.heartbeat(1, hb(0));
    clock.advance(5_000 + HEARTBEAT_LOST_AFTER_MS - 1);
    expect(surface.contacts).toEqual([]);
  });

  test('speech the user talked over no longer holds lost contact off', () => {
    live();
    line.replyAudio(1, 10_000);
    clock.advance(500);
    line.replyStopped();
    clock.advance(HEARTBEAT_LOST_AFTER_MS);
    expect(surface.contacts).toEqual([false]);
  });

  test('before the acknowledgement the ack timeout judges the attempt, not the heartbeat', () => {
    line.start();
    line.heartbeat(1, hb(0));
    clock.advance(HEARTBEAT_LOST_AFTER_MS * 2);
    expect(line.phase).toBe('connecting');
  });
});

describe('the call log', () => {
  test('a drop is logged with why and the connection quality, and sent once the line is back', () => {
    live();
    line.heartbeat(1, hb(0, 's1', 30));
    clock.advance(1_000);
    line.heartbeat(1, hb(1, 's1', 50));
    clock.advance(2_000); // late
    line.heartbeat(1, hb(4, 's1', 40)); // 2 and 3 never came
    clock.advance(HEARTBEAT_LOST_AFTER_MS);
    line.lost(1, 'connection_closed', 'closed');
    expect(surface.logs()).toEqual([]);
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.acked(2, 's2');
    const [log] = surface.logs();
    expect(log?.sessionId).toBe('s2');
    expect(log?.entries).toEqual([
      {
        kind: 'audio_stopped',
        at: expect.any(Number),
        sessionId: 's1',
        reason: 'connection_closed',
        detail: 'closed',
      },
      {
        kind: 'quality',
        at: expect.any(Number),
        sessionId: 's1',
        heartbeats: 3,
        lost: 2,
        late: 1,
        maxGapMs: HEARTBEAT_LOST_AFTER_MS,
        rttMs: { min: 30, avg: 40, max: 50 },
      },
      {
        kind: 'reconnected',
        at: expect.any(Number),
        sessionId: 's2',
        downMs: CALL_RESUME_DELAYS_MS[0],
        attempts: 1,
      },
    ]);
    // Sent once, then cleared.
    line.heartbeat(2, hb(1, 's2'));
    expect(surface.logs()).toHaveLength(1);
  });

  test('a session with no heartbeat yet logs its quality from the acknowledgement', () => {
    live();
    clock.advance(1_000);
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.acked(2, 's2');
    expect(surface.logs()[0]?.entries[1]).toMatchObject({
      kind: 'quality',
      heartbeats: 0,
      maxGapMs: 1_000,
    });
  });

  test('times each step of a turn', () => {
    live();
    line.heartbeat(1, hb(0));
    line.turn('speech_end');
    clock.advance(300);
    line.turn('transcript');
    clock.advance(900);
    line.turn('reply_audio');
    line.turn('reply_audio');
    line.heartbeat(1, hb(1));
    clock.advance(2_000);
    line.turn('reply_end');
    // A reply end with no turn open, and a turn with nothing timed, log nothing.
    line.turn('reply_end');
    line.turn('reply_audio');
    line.end();
    const entries = surface.logs()[0]?.entries ?? [];
    expect(entries.filter((e) => e.kind === 'turn')).toEqual([
      {
        kind: 'turn',
        at: expect.any(Number),
        sessionId: 's1',
        speechToTextMs: 300,
        modelMs: 900,
        voiceMs: 2_000,
      },
    ]);
  });

  test('a turn cut short is logged with what it reached when the next begins', () => {
    live();
    line.heartbeat(1, hb(0));
    line.turn('transcript');
    clock.advance(500);
    line.turn('reply_audio');
    line.turn('speech_end');
    line.turn('speech_end');
    line.end();
    const turns = (surface.logs()[0]?.entries ?? []).filter((e) => e.kind === 'turn');
    expect(turns).toEqual([
      { kind: 'turn', at: expect.any(Number), sessionId: 's1', modelMs: 500, voiceMs: 0 },
    ]);
  });

  test('audio stopping on the device is logged while the line is up, and only then', () => {
    line.start();
    line.audioStopped('audio_focus_taken', 'before it connected');
    line.acked(1, 's1');
    line.heartbeat(1, hb(0));
    line.audioStopped('audio_focus_taken', 'AUDIOFOCUS_LOSS');
    line.turn('speech_end');
    line.end();
    line.audioStopped('output_device_changed', 'after it ended');
    line.turn('speech_end');
    const entries = surface.logs()[0]?.entries ?? [];
    expect(entries.map((e) => e.kind)).toEqual(['audio_stopped', 'quality']);
    expect(entries[0]).toMatchObject({ reason: 'audio_focus_taken', detail: 'AUDIOFOCUS_LOSS' });
  });

  test('a log that could not be sent is kept for the next chance', () => {
    live();
    line.heartbeat(1, hb(0));
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    surface.open = false;
    line.acked(2, 's2');
    line.heartbeat(2, hb(0, 's2'));
    surface.open = true;
    // Steady heartbeats do not send it; the end of the call does.
    line.heartbeat(2, hb(1, 's2'));
    expect(surface.logs()).toHaveLength(0);
    line.end();
    expect(surface.logs()[0]?.entries.map((e) => e.kind)).toEqual([
      'audio_stopped',
      'quality',
      'reconnected',
      'quality',
    ]);
  });

  test('a log that outgrows its cap drops the oldest entries and says how many', () => {
    live();
    line.heartbeat(1, hb(0));
    for (let i = 0; i < CALL_LOG_MAX_ENTRIES + 7; i++) {
      line.audioStopped('output_device_changed', `change ${i}`);
    }
    line.end();
    const [log] = surface.logs();
    expect(log?.entries).toHaveLength(CALL_LOG_MAX_ENTRIES);
    expect(log?.dropped).toBe(8);
    expect(log?.entries[0]).toMatchObject({ detail: 'change 8' });
  });

  test('ending the call sends the log, then the line stops for good', () => {
    live();
    line.heartbeat(1, hb(0));
    line.end();
    line.end();
    expect(surface.logs()).toHaveLength(1);
    expect(surface.logs()[0]?.entries.map((e) => e.kind)).toEqual(['quality']);
    expect(clock.pending()).toBe(0);
    line.lost(1, 'connection_closed', 'closed');
    expect(surface.dials).toHaveLength(1);
  });

  test('ending a call that is not live sends nothing and stops every timer', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    line.end();
    expect(surface.logs()).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});

describe('a reported error', () => {
  test('fails the call, live or not, and the close that follows is not a drop', () => {
    live();
    line.fail(1, 'mic_silent: no audio');
    expect(surface.phases.at(-1)).toEqual({
      next: 'failed',
      prev: 'live',
      reason: 'mic_silent: no audio',
    });
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(60_000);
    expect(surface.dials).toHaveLength(1);
  });
});

test('uses the real clock by default', () => {
  const real = new CallLine(surface);
  real.start();
  expect(real.attempt).toBe(1);
  real.acked(1, 's1');
  real.heartbeat(1, hb(0));
  real.end();
  expect(surface.logs()[0]?.entries[0]).toMatchObject({ kind: 'quality', heartbeats: 1 });
});

describe('a voice agent that stalls before the call connects', () => {
  const stall = {
    code: 'elevenlabs_unavailable',
    message: 'ElevenLabs agent did not start within 12s',
  } as const;

  test('is dialled once more, and the call is not failed yet', () => {
    line.start();
    line.fail(1, stall);
    expect(surface.dials.map((d) => d.attempt)).toEqual([1, 2]);
    expect(surface.hungUp).toEqual([1]);
    expect(line.phase).toBe('connecting');
    line.acked(2, 's2');
    expect(line.phase).toBe('live');
  });

  test('fails loudly when the retry stalls too', () => {
    line.start();
    line.fail(1, stall);
    line.fail(2, stall);
    expect(line.phase).toBe('failed');
    expect(surface.dials).toHaveLength(2);
    expect(surface.phases.at(-1)?.reason).toBe(stall);
  });

  test('other start errors are not retried', () => {
    line.start();
    line.fail(1, 'mic_silent: no audio');
    expect(surface.dials).toHaveLength(1);
    expect(line.phase).toBe('failed');
  });
});

describe('a dropped line that is replaced by a fresh dial', () => {
  test('its unsent log goes up with the next line, not lost with the old one', () => {
    live();
    line.lost(1, 'connection_closed', 'Software caused connection abort');
    surface.open = false;
    const carried = line.end();
    expect(carried.map((e) => e.kind)).toEqual(['audio_stopped', 'quality']);
    expect(surface.logs()).toHaveLength(0);

    surface.open = true;
    const next = new CallLine(surface, clock, carried);
    next.start();
    next.acked(next.attempt, 's2');
    const sent = surface.logs();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.entries.map((e) => e.kind)).toEqual(['audio_stopped', 'quality']);
    expect(sent[0]!.entries[0]).toMatchObject({ sessionId: 's1', reason: 'connection_closed' });
  });
});

describe('the session the call ends', () => {
  test('is unknown until the first dial has a session', () => {
    line.start();
    expect(line.sessionId).toBeNull();
  });

  test('is the dialled session while connecting, so a call that fails there ends it on the host', () => {
    line.start();
    line.dialled(1, 's1');
    expect(line.sessionId).toBe('s1');
    clock.advance(CALL_ACK_TIMEOUT_MS);
    expect(line.phase).toBe('failed');
    expect(line.sessionId).toBe('s1');
  });

  test('a session reported after its attempt was written off is still the one to end', () => {
    line.start();
    clock.advance(CALL_ACK_TIMEOUT_MS);
    line.dialled(1, 's1');
    expect(line.sessionId).toBe('s1');
  });

  test('once live, it is the live session, whatever a resume attempt dials', () => {
    live();
    line.lost(1, 'connection_closed', 'closed');
    clock.advance(CALL_RESUME_DELAYS_MS[0]!);
    line.dialled(2, 's2');
    expect(line.sessionId).toBe('s1');
  });

  test("an older attempt's session is ignored", () => {
    line.start();
    line.fail(1, { code: 'elevenlabs_unavailable', message: 'stalled' });
    line.dialled(2, 's2');
    line.dialled(1, 's1');
    expect(line.sessionId).toBe('s2');
  });
});

describe('what the notification says about the line', () => {
  test('says Lost contact over Connecting, and nothing when live or paused', async () => {
    const { lineStatusText } = await import('../src/call-line.js');
    expect(lineStatusText({ paused: false, reconnecting: false, connecting: false })).toBeNull();
    expect(lineStatusText({ paused: false, reconnecting: false, connecting: true })).toBe(
      'Connecting…',
    );
    expect(lineStatusText({ paused: false, reconnecting: true, connecting: true })).toBe(
      'Lost contact',
    );
    expect(lineStatusText({ paused: true, reconnecting: true, connecting: true })).toBeNull();
  });

  test('says On hold for a call held for another call', async () => {
    const { lineStatusText } = await import('../src/call-line.js');
    expect(
      lineStatusText({ paused: true, held: true, reconnecting: false, connecting: false }),
    ).toBe('On hold');
  });
});
