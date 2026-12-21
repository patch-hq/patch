import { describe, expect, it, vi } from 'vitest';
import {
  cloudFluxStream,
  newDirectCallMeter,
  startDirectCall,
  type DirectStreamingStt,
  type PreparedSpeech,
} from '../src/direct-call-runtime.js';
import {
  directCallFluxSettings,
  DEFAULT_FLUX_EOT_THRESHOLD,
  DEFAULT_FLUX_EOT_TIMEOUT_MS,
} from '../src/flux.js';
import { speechTuningIsCustom } from '../src/silero-vad.js';
import type { FluxEvent } from '../src/flux.js';

const flush = () => new Promise((r) => setTimeout(r, 0));
const pcm = (n = 1600) => new Int16Array(n).fill(100);

type Handlers = Parameters<DirectStreamingStt['open']>[0];

function fakeFlux() {
  const opens: Array<{ h: Handlers; pushed: Int16Array[]; closed: boolean }> = [];
  const flux: DirectStreamingStt = {
    label: 'Deepgram Flux',
    open(h) {
      const s = { h, pushed: [] as Int16Array[], closed: false };
      opens.push(s);
      return { push: (p) => void s.pushed.push(p), close: () => void (s.closed = true) };
    },
  };
  return { flux, opens };
}

function harness(extra: { now?: () => number } = {}) {
  const f = fakeFlux();
  const sent: string[] = [];
  const timings: string[] = [];
  const stopped: string[] = [];
  const problems: string[] = [];
  const statuses: string[] = [];
  const call = startDirectCall(
    {
      flux: f.flux,
      tts: {
        label: 'Kokoro',
        prepare: vi.fn(async (text: string): Promise<PreparedSpeech> => {
          return {
            play: () => new Promise<void>(() => undefined),
            stop: () => void stopped.push(text),
          };
        }),
      },
    },
    {
      sendTurn: async (t) => void sent.push(t),
      onTiming: (l) => timings.push(l),
      onProblem: (p) => problems.push(p),
      reconnectDelayMs: () => 5,
      ...extra,
    },
    (s) => statuses.push(`${s.line}${s.failure ? ` [${s.failure}]` : ''}`),
  );
  const ev = (e: FluxEvent) => f.opens.at(-1)!.h.onEvent(e);
  return { call, ...f, sent, timings, stopped, problems, statuses, ev };
}

const end = (over: Partial<Extract<FluxEvent, { turnIndex: number }>> = {}): FluxEvent => ({
  kind: 'end',
  turnIndex: 0,
  transcript: 'hello there friend',
  windowEnd: 3.4,
  lastWordEnd: 3.0,
  confidence: 0.83,
  trigger: 'model',
  ...over,
});

describe('a direct call on Deepgram Flux', () => {
  it("Flux's end of turn sends the words, with no detector or per-utterance transcription", async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    expect(h.opens).toHaveLength(1);
    expect(h.opens[0]!.pushed).toHaveLength(1);
    h.ev({ kind: 'ready' });
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0.4 });
    expect(h.call.status().line).toBe('hearing');
    h.ev({ kind: 'update', turnIndex: 0, transcript: 'hello', windowEnd: 1 });
    h.ev(end());
    await flush();
    await flush();
    expect(h.sent).toEqual(['hello there friend']);
    expect(h.call.status().line).toBe('listening');
  });

  it('logs the turn in the lines scripts/direct-call-turns.mjs reads, with how long after the last word it ended', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.ev({ kind: 'start', turnIndex: 0, transcript: 'hello', windowEnd: 0.7, firstWordStart: 0.4 });
    h.ev(end());
    await flush();
    await flush();
    expect(h.timings).toContain('u1 speech started (flux turn 0)');
    expect(h.timings).toContain(
      'u1 turn ended by flux after 3.0s (confidence 0.83, trigger model, last word 400ms before)',
    );
    expect(h.timings).toContain('u1 transcribe 0ms for 3.0s of audio: "hello there friend"');
    expect(h.timings.some((l) => /^u1 send \d+ms; \d+ms from the end of speech$/.test(l))).toBe(
      true,
    );
  });

  it('eager end of turn and a resumed turn are logged and send nothing', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0 });
    h.ev({ kind: 'eager', turnIndex: 0, transcript: 'hello', windowEnd: 1, confidence: 0.4 });
    h.ev({ kind: 'resumed', turnIndex: 0, transcript: 'hello', windowEnd: 1.2 });
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.timings.some((l) => l.startsWith('u1 flux eager end of turn (confidence 0.40)'))).toBe(
      true,
    );
    expect(h.timings).toContain('u1 flux turn resumed after an eager end');
  });

  it('updates with no words (Flux reports silence that way) are not speech and do not interrupt', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.call.agentText(1, 'This first sentence is long enough to be spoken on its own.', true);
    await flush();
    await flush();
    h.ev({ kind: 'update', turnIndex: 1, transcript: '', windowEnd: 4, confidence: 0.7 });
    await flush();
    expect(h.call.status().line).toBe('speaking');
    expect(h.stopped).toEqual([]);
    expect(h.timings.some((l) => l.includes('speech started'))).toBe(false);
  });

  it('a turn with no words sends nothing', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0 });
    h.ev(end({ transcript: '  ' }));
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.call.status().line).toBe('listening');
  });

  it('speech over a reply being read stops it (barge-in)', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And a second.',
      true,
    );
    await flush();
    await flush();
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 5 });
    await flush();
    expect(h.stopped.length).toBeGreaterThan(0);
    expect(h.timings.some((l) => l.includes('while a reply is being read'))).toBe(true);
  });

  it('muting closes the stream and drops the turn; unmuting opens it afresh on the next audio', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0 });
    h.call.setMuted(true);
    expect(h.opens[0]!.closed).toBe(true);
    expect(h.call.status().line).toBe('listening');
    h.call.pushPcm(pcm());
    expect(h.opens).toHaveLength(1);
    // The closed stream's late events are ignored.
    h.opens[0]!.h.onEvent(end());
    await flush();
    expect(h.sent).toEqual([]);
    h.call.setMuted(false);
    h.call.pushPcm(pcm());
    expect(h.opens).toHaveLength(2);
  });

  it('ending the call (a pause, a hang-up) closes the stream and nothing more is sent', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.call.end();
    expect(h.opens[0]!.closed).toBe(true);
    h.call.pushPcm(pcm());
    expect(h.opens).toHaveLength(1);
  });

  it('a dropped stream shows on the bar naming Flux, reconnects, and clears on ready', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.ev({ kind: 'ready' });
    h.ev({ kind: 'start', turnIndex: 0, transcript: '', windowEnd: 0 });
    h.opens[0]!.h.onClosed(new Error('connection dropped'), true);
    expect(h.call.status().failure).toBe('Deepgram Flux — connection dropped · trying again');
    expect(h.call.status().line).toBe('listening');
    expect(h.timings).toContain('u1 turn lost: the stream to Deepgram Flux ended mid-turn');
    expect(h.problems).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.opens).toHaveLength(2);
    h.call.pushPcm(pcm());
    expect(h.opens[1]!.pushed).toHaveLength(1);
    h.opens[1]!.h.onEvent({ kind: 'ready' });
    expect(h.call.status().failure).toBeNull();
  });

  it('a refusal (key, credit) shows, is not retried, and is not answered by another engine', async () => {
    const h = harness();
    h.call.pushPcm(pcm());
    h.opens[0]!.h.onClosed(new Error('out of credit'), false);
    expect(h.call.status().failure).toBe('Deepgram Flux — out of credit');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.opens).toHaveLength(1);
    h.call.pushPcm(pcm());
    expect(h.sent).toEqual([]);
  });
});

describe('Flux settings', () => {
  it("default to Deepgram's, eager end of turn off", () => {
    expect(directCallFluxSettings({})).toEqual({
      eotThreshold: DEFAULT_FLUX_EOT_THRESHOLD,
      eotTimeoutMs: DEFAULT_FLUX_EOT_TIMEOUT_MS,
    });
    expect(DEFAULT_FLUX_EOT_THRESHOLD).toBe(0.7);
    expect(DEFAULT_FLUX_EOT_TIMEOUT_MS).toBe(5000);
  });
  it('are used as set; null turns eager off', () => {
    expect(
      directCallFluxSettings({
        directCallFluxEotThreshold: 0.9,
        directCallFluxEagerEotThreshold: 0.4,
        directCallFluxEotTimeoutMs: 8000,
      }),
    ).toEqual({ eotThreshold: 0.9, eagerEotThreshold: 0.4, eotTimeoutMs: 8000 });
    expect(directCallFluxSettings({ directCallFluxEagerEotThreshold: null })).not.toHaveProperty(
      'eagerEotThreshold',
    );
  });
  it('count as custom tuning only when set', () => {
    expect(speechTuningIsCustom({ directCallFluxEagerEotThreshold: null })).toBe(false);
    expect(speechTuningIsCustom({ directCallFluxEotThreshold: 0.8 })).toBe(true);
  });
});

describe('the Flux client', () => {
  function client() {
    const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
    let push: (l: unknown) => void = () => undefined;
    let finish: (e?: Error) => void = () => undefined;
    let signal: AbortSignal | undefined;
    const meter = newDirectCallMeter();
    const stream = {
      flux: cloudFluxStream({
        post: async (path, body) => {
          posts.push({ path, body: body as Record<string, unknown> });
          return undefined as never;
        },
        stream: (_path, _body, s) => {
          signal = s;
          const queue: unknown[] = [];
          let wake: (() => void) | null = null;
          let done: Error | true | null = null;
          push = (l) => {
            queue.push(l);
            wake?.();
          };
          finish = (e) => {
            done = e ?? true;
            wake?.();
          };
          return (async function* () {
            for (;;) {
              if (queue.length > 0) yield queue.shift();
              else if (done) {
                if (done !== true) throw done;
                return;
              } else await new Promise<void>((r) => (wake = r));
            }
          })();
        },
        chatId: 'c1',
        params: { model: 'flux-general-en', eotThreshold: 0.7, eotTimeoutMs: 5000 },
        meter,
      }),
      posts,
      meter,
      push: (l: unknown) => push(l),
      finish: (e?: Error) => finish(e),
      aborted: () => signal?.aborted,
    };
    return stream;
  }

  it('holds the microphone until the host says ready, then sends it in order', async () => {
    const c = client();
    const events: FluxEvent[] = [];
    const s = c.flux.open({ onEvent: (e) => events.push(e), onClosed: () => undefined });
    s.push(new Int16Array(1600));
    c.push({ sessionId: 's1' });
    await flush();
    expect(c.posts).toHaveLength(0);
    c.push({ event: { kind: 'ready' } });
    await flush();
    await flush();
    expect(c.posts).toHaveLength(1);
    expect(c.posts[0]!.path).toBe('/api/voice/direct/flux/audio');
    expect(c.posts[0]!.body).toMatchObject({ chatId: 'c1', sessionId: 's1', seq: 0 });
    s.push(new Int16Array(800));
    await flush();
    expect(c.posts).toHaveLength(1);
    s.push(new Int16Array(800));
    await flush();
    await flush();
    expect(c.posts[1]!.body).toMatchObject({ seq: 1 });
    expect(events.map((e) => e.kind)).toEqual(['ready']);
  });

  it('counts what the stream carried, and what the host priced, when it closes', async () => {
    const c = client();
    const s = c.flux.open({ onEvent: () => undefined, onClosed: () => undefined });
    c.push({ sessionId: 's1' });
    c.push({ event: { kind: 'ready' } });
    s.push(new Int16Array(16000));
    await flush();
    await flush();
    c.push({
      event: { kind: 'end', turnIndex: 0, transcript: 'x', windowEnd: 1, costUsd: 0.0001 },
    });
    await flush();
    s.close();
    expect(c.aborted()).toBe(true);
    expect(c.meter.utteranceSeconds).toEqual([1]);
    expect(c.meter.costUsd).toBeCloseTo(0.0001);
  });

  it("an error line is the host's refusal and says whether trying again can help", async () => {
    const c = client();
    const closed: Array<[string, boolean]> = [];
    c.flux.open({ onEvent: () => undefined, onClosed: (e, r) => closed.push([e.message, r]) });
    c.push({ sessionId: 's1' });
    c.push({ error: { message: 'the key was refused', retryable: false } });
    await flush();
    await flush();
    expect(closed).toEqual([['the key was refused', false]]);
  });

  it('a transport failure before the stream was ever ready is not retried', async () => {
    const c = client();
    const closed: Array<[string, boolean]> = [];
    c.flux.open({ onEvent: () => undefined, onClosed: (e, r) => closed.push([e.message, r]) });
    c.finish(new Error('HTTP 409'));
    await flush();
    await flush();
    expect(closed).toEqual([['HTTP 409', false]]);
  });
});
