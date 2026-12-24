import { describe, expect, it, vi } from 'vitest';
import {
  LEG_FINISH_TIMEOUT_MS,
  MAX_REPLAY_SAMPLES,
  MAX_RESUMES,
  REPLAY_PIECE_SAMPLES,
  createLiveLeg,
  joinWords,
  samplesFrom,
  type LegFrames,
  type LegSocket,
} from '../../src/recordings/liveLeg.js';

const pcm = (...v: number[]): Int16Array => Int16Array.from(v);

describe('samplesFrom', () => {
  it('is the audio from a sample on, across chunks', () => {
    const chunks = [pcm(1, 2, 3), pcm(4, 5), pcm(6)];
    expect([...samplesFrom(chunks, 0)]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...samplesFrom(chunks, 4)]).toEqual([5, 6]);
    expect([...samplesFrom(chunks, 6)]).toEqual([]);
    expect([...samplesFrom(chunks, 9)]).toEqual([]);
  });
});

it('joinWords skips the empty', () => {
  expect(joinWords('', 'a', '', 'b')).toBe('a b');
});

function rig(opts: { up?: boolean } = {}) {
  const sockets: { frames: LegFrames; sent: Int16Array[]; finished: number; closed: boolean }[] =
    [];
  const chunks: Int16Array[] = [];
  let up = opts.up ?? true;
  let onUp: (() => void) | null = null;
  const words: string[] = [];
  const stopped: unknown[] = [];
  let back = 0;
  const leg = createLiveLeg({
    open(frames) {
      const s = { frames, sent: [] as Int16Array[], finished: 0, closed: false };
      sockets.push(s);
      const sock: LegSocket = {
        send: (p) => void s.sent.push(p),
        finish: () => void s.finished++,
        close: () => void (s.closed = true),
      };
      return sock;
    },
    audioFrom: (from) => samplesFrom(chunks, from),
    captured: () => chunks.reduce((n, c) => n + c.length, 0),
    link: {
      isUp: () => up,
      onUp: (cb) => {
        onUp = cb;
        return () => void (onUp = null);
      },
    },
    onWords: (t) => void words.push(t),
    onStopped: (f) => void stopped.push(f),
    onBack: () => void back++,
  });
  const speak = (...v: number[]): void => {
    const p = pcm(...v);
    chunks.push(p);
    leg.push(p);
  };
  return {
    leg,
    sockets,
    words,
    stopped,
    speak,
    backCount: () => back,
    setUp: (v: boolean) => {
      up = v;
      if (v) onUp?.();
    },
    hasLinkWatch: () => onUp !== null,
    chunks,
  };
}

describe('a live leg', () => {
  it('shows the words and answers a stop with the host final', async () => {
    const r = rig();
    r.speak(1, 2);
    expect(r.sockets[0]!.sent).toHaveLength(1);
    r.sockets[0]!.frames.onPartial('hello');
    expect(r.words).toEqual(['hello']);
    const done = r.leg.finish();
    expect(r.sockets[0]!.finished).toBe(1);
    r.sockets[0]!.frames.onFinal('hello there');
    expect(await done).toEqual({ kind: 'text', text: 'hello there' });
  });

  it('after a drop with the link up, opens a new session and sends the audio from the settled mark', async () => {
    const r = rig();
    r.speak(1, 2, 3, 4);
    r.sockets[0]!.frames.onConfirmed(2, 'one');
    r.speak(5, 6);
    r.sockets[0]!.frames.onLost('socket closed', true);
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.sockets).toHaveLength(2);
    expect(r.sockets[1]!.sent.map((p) => [...p])).toEqual([[3, 4, 5, 6]]);
    r.sockets[1]!.frames.onPartial('two');
    expect(r.words).toEqual(['one two']);
    r.speak(7);
    expect(r.sockets[1]!.sent.at(-1)).toEqual(pcm(7));
    const done = r.leg.finish();
    r.sockets[1]!.frames.onFinal('two three');
    expect(await done).toEqual({ kind: 'text', text: 'one two three' });
  });

  it('settled words of a later session are added to the earlier ones, and a mark that goes backwards is ignored', async () => {
    const r = rig();
    r.speak(1, 2, 3, 4);
    r.sockets[0]!.frames.onConfirmed(2, 'one');
    r.sockets[0]!.frames.onLost('x', true);
    r.sockets[1]!.frames.onConfirmed(1, 'two');
    r.sockets[1]!.frames.onConfirmed(1, 'stale');
    r.sockets[1]!.frames.onLost('y', true);
    expect(r.sockets[2]!.sent.map((p) => [...p])).toEqual([[4]]);
    const done = r.leg.finish();
    r.sockets[2]!.frames.onFinal('three');
    expect(await done).toEqual({ kind: 'text', text: 'one two three' });
  });

  it('with the link down says so, and carries on when the link comes back', () => {
    const r = rig({ up: false });
    r.speak(1, 2);
    r.sockets[0]!.frames.onConfirmed(1, 'one');
    r.sockets[0]!.frames.onLost('down', true);
    expect(r.stopped).toEqual(['down']);
    expect(r.sockets).toHaveLength(1);
    r.speak(3);
    expect(r.sockets[0]!.sent).toHaveLength(1);
    r.setUp(true);
    expect(r.sockets).toHaveLength(2);
    expect(r.sockets[1]!.sent.map((p) => [...p])).toEqual([[2, 3]]);
    r.sockets[1]!.frames.onPartial('two');
    expect(r.backCount()).toBe(1);
    r.sockets[1]!.frames.onPartial('two more');
    expect(r.backCount()).toBe(1);
    r.setUp(true);
    expect(r.sockets).toHaveLength(2);
  });

  it('a stop while it waits for the link reads from the settled mark', async () => {
    const r = rig({ up: false });
    r.speak(1, 2);
    r.sockets[0]!.frames.onConfirmed(1, 'one');
    r.sockets[0]!.frames.onLost('down', true);
    expect(await r.leg.finish()).toEqual({ kind: 'tail', from: 1, prefix: 'one' });
    r.setUp(true);
    expect(r.sockets).toHaveLength(1);
  });

  it('a stop that finds the socket lost before the host answered reads from the mark', async () => {
    const r = rig();
    r.speak(1, 2);
    r.sockets[0]!.frames.onConfirmed(1, 'one');
    const done = r.leg.finish();
    r.sockets[0]!.frames.onLost('gone', true);
    expect(await done).toEqual({ kind: 'tail', from: 1, prefix: 'one' });
    expect(r.sockets).toHaveLength(1);
  });

  it('a host that does not answer a stop in time is read from the mark', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.speak(1);
    const done = r.leg.finish();
    await vi.advanceTimersByTimeAsync(LEG_FINISH_TIMEOUT_MS);
    expect(await done).toEqual({ kind: 'tail', from: 0, prefix: '' });
    vi.useRealTimers();
  });

  it('a host failure that a new session would repeat stops the live words for good', async () => {
    const r = rig();
    r.speak(1, 2);
    r.sockets[0]!.frames.onLost({ code: 'voice_key_missing' }, false);
    expect(r.stopped).toEqual([{ code: 'voice_key_missing' }]);
    expect(r.sockets).toHaveLength(1);
    r.speak(3);
    expect(r.sockets[0]!.sent).toHaveLength(1);
    expect(await r.leg.finish()).toEqual({ kind: 'tail', from: 0, prefix: '' });
  });

  it('a stop for good while a stop is waiting answers it with the tail', async () => {
    const r = rig();
    r.speak(1);
    const done = r.leg.finish();
    r.sockets[0]!.frames.onLost('refused', false);
    expect(await done).toEqual({ kind: 'tail', from: 0, prefix: '' });
  });

  it('does not send more than the replay limit again', () => {
    const r = rig();
    r.chunks.push(new Int16Array(MAX_REPLAY_SAMPLES + 1));
    r.sockets[0]!.frames.onLost('x', true);
    expect(r.sockets).toHaveLength(1);
    expect(r.stopped).toEqual(['x']);
  });

  it('gives up after its resumes are spent', () => {
    const r = rig();
    r.speak(1);
    for (let i = 0; i < MAX_RESUMES; i++) r.sockets.at(-1)!.frames.onLost('x', true);
    expect(r.sockets).toHaveLength(MAX_RESUMES + 1);
    expect(r.stopped).toEqual([]);
    r.sockets.at(-1)!.frames.onLost('last', true);
    expect(r.sockets).toHaveLength(MAX_RESUMES + 1);
    expect(r.stopped).toEqual(['last']);
  });

  it('too much to send again when the link returns stops it for good', () => {
    const r = rig({ up: false });
    r.sockets[0]!.frames.onLost('down', true);
    r.chunks.push(new Int16Array(MAX_REPLAY_SAMPLES + 1));
    r.setUp(true);
    expect(r.sockets).toHaveLength(1);
    // Told once for the drop, not again when the replay turns out to be too long.
    expect(r.stopped).toEqual(['down']);
    expect(r.hasLinkWatch()).toBe(false);
  });

  it('ignores a second loss report, and the frames of a session it has left or closed', () => {
    const r = rig();
    r.speak(1);
    const first = r.sockets[0]!.frames;
    first.onLost('x', true);
    first.onLost('x again', true);
    first.onPartial('old');
    first.onFinal('old');
    first.onConfirmed(1, 'old');
    expect(r.sockets).toHaveLength(2);
    expect(r.words).toEqual([]);
    r.leg.close();
    r.sockets[1]!.frames.onPartial('after close');
    r.sockets[1]!.frames.onLost('x', true);
    expect(r.words).toEqual([]);
    expect(r.sockets[1]!.closed).toBe(true);
  });

  it('a final that nobody is waiting for is ignored', () => {
    const r = rig();
    r.sockets[0]!.frames.onFinal('early');
    r.leg.close();
  });

  it('closing a leg that is waiting for the link stops watching it', () => {
    const r = rig({ up: false });
    r.sockets[0]!.frames.onLost('down', true);
    expect(r.hasLinkWatch()).toBe(true);
    r.leg.close();
    expect(r.hasLinkWatch()).toBe(false);
  });

  it('a link that comes up after the stop is left alone', () => {
    const r = rig({ up: false });
    r.speak(1);
    r.sockets[0]!.frames.onLost('down', true);
    void r.leg.finish();
    r.setUp(true);
    expect(r.sockets).toHaveLength(1);
  });

  it('counts only sessions that settled nothing new: a long dictation on a bad link keeps its live words', () => {
    const r = rig();
    r.speak(1);
    for (let i = 1; i <= MAX_RESUMES * 3; i++) {
      r.sockets.at(-1)!.frames.onConfirmed(i, `w${i}`);
      r.sockets.at(-1)!.frames.onLost('x', true);
    }
    expect(r.sockets).toHaveLength(MAX_RESUMES * 3 + 1);
    expect(r.stopped).toEqual([]);
  });

  it('sends a replay in pieces of the size live audio uses, in order', () => {
    const r = rig();
    const long = Int16Array.from({ length: REPLAY_PIECE_SAMPLES * 3 + 5 }, (_, i) => i);
    r.chunks.push(long);
    r.sockets[0]!.frames.onLost('x', true);
    const sent = r.sockets[1]!.sent;
    expect(sent.map((p) => p.length)).toEqual([
      REPLAY_PIECE_SAMPLES,
      REPLAY_PIECE_SAMPLES,
      REPLAY_PIECE_SAMPLES,
      5,
    ]);
    expect(sent.flatMap((p) => [...p])).toEqual([...long]);
  });

  it('tells the person once for a drop, and again only after the words were back', () => {
    const r = rig({ up: false });
    r.speak(1);
    r.sockets[0]!.frames.onLost('down', true);
    r.sockets[0]!.frames.onLost('down again', true);
    expect(r.stopped).toEqual(['down']);
    r.setUp(true);
    r.sockets[1]!.frames.onPartial('hi');
    r.setUp(false);
    r.sockets[1]!.frames.onLost('down 2', true);
    expect(r.stopped).toEqual(['down', 'down 2']);
  });
});
