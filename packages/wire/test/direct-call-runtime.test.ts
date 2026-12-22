import { describe, expect, it, vi } from 'vitest';
import {
  agentWorkingSound,
  feedAgentReply,
  traceAgentTools,
  replyStartSeq,
  startDirectCall,
  type DirectCallEngines,
  type DirectCallOptions,
  type DirectVad,
  type DirectCallStatus,
  PLAY_MARGIN_MS,
  type PreparedSpeech,
  type ReadingAt,
  EngineError,
} from '../src/direct-call-runtime.js';

const RATE = 16000;
/** `ms` of a loud tone or of silence, in 20 ms frames. */
function frames(ms: number, loud: boolean): Int16Array[] {
  const out: Int16Array[] = [];
  for (let t = 0; t < ms; t += 20) {
    const f = new Int16Array((RATE * 20) / 1000);
    if (loud) for (let i = 0; i < f.length; i++) f[i] = Math.round(8000 * Math.sin(i / 3));
    out.push(f);
  }
  return out;
}
/** A fake Silero: a window with any sound in it is speech, a silent one is not. */
function fakeVad(): DirectVad & { resets: number } {
  const vad = {
    label: 'Silero VAD',
    resets: 0,
    probability: async (w: Int16Array) => (w.some((x) => x !== 0) ? 0.9 : 0.01),
    reset() {
      vad.resets++;
    },
  };
  return vad;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function harness(over: Partial<DirectCallEngines> = {}, extra: Partial<DirectCallOptions> = {}) {
  const sent: string[] = [];
  const statuses: DirectCallStatus[] = [];
  const played: string[] = [];
  const stopped: string[] = [];
  const plays: Array<() => void> = [];
  const engines: DirectCallEngines = {
    stt: { label: 'Parakeet', transcribe: vi.fn(async () => 'hello there friend') },
    tts: {
      label: 'Kokoro',
      prepare: vi.fn(async (text: string): Promise<PreparedSpeech> => {
        let done: () => void = () => {};
        return {
          play: () =>
            new Promise<void>((r) => {
              played.push(text);
              done = r;
              plays.push(r);
            }),
          stop: () => {
            stopped.push(text);
            done();
          },
        };
      }),
    },
    turn: { label: 'Smart Turn', probability: vi.fn(async () => 0.9) },
    vad: fakeVad(),
    ...over,
  };
  const call = startDirectCall(
    engines,
    {
      sendTurn: async (t) => void sent.push(t),
      now: () => 1000,
      ...extra,
    },
    (s) => statuses.push(s),
  );
  const say = (ms: number) => frames(ms, true).forEach((f) => call.pushPcm(f));
  const quiet = (ms: number) => frames(ms, false).forEach((f) => call.pushPcm(f));
  return { call, engines, sent, statuses, played, stopped, plays, say, quiet };
}

describe('direct call runtime', () => {
  it('Smart Turn at a short pause ends the utterance, which is read and sent', async () => {
    const h = harness();
    h.quiet(200);
    h.say(1500);
    h.quiet(800);
    await flush();
    await flush();
    expect(h.engines.turn.probability).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual(['hello there friend']);
  });

  it('Smart Turn is asked at the stop of speech, with no fixed wait', async () => {
    const h = harness();
    h.quiet(200);
    h.say(1500);
    h.quiet(260); // barely more than the 200 ms stop
    await flush();
    await flush();
    expect(h.engines.turn.probability).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual(['hello there friend']);
  });

  it('an unfinished verdict keeps listening until 2.8 s more quiet; the next stop asks again', async () => {
    const answers = [0.1, 0.9];
    const probability = vi.fn(async () => answers.shift() ?? 0.9);
    const h = harness({ turn: { label: 'Smart Turn', probability } });
    h.quiet(200);
    h.say(1500);
    h.quiet(2500);
    await flush();
    expect(probability).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
    h.say(1000);
    h.quiet(300);
    await flush();
    await flush();
    expect(probability).toHaveBeenCalledTimes(2);
    expect(h.sent).toEqual(['hello there friend']);
    // Both stretches of speech were in the one utterance that was read.
    const read = (h.engines.stt.transcribe as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as Int16Array;
    expect(read.length).toBeGreaterThan(RATE * 2.5);
  });

  it('an utterance is not cut at two minutes', async () => {
    const h = harness({ turn: { label: 'Smart Turn', probability: async () => 0.1 } });
    h.quiet(200);
    for (let i = 0; i < 13; i++) h.say(10_000);
    h.quiet(300);
    await flush();
    expect(h.sent).toEqual([]);
    expect(h.engines.stt.transcribe).not.toHaveBeenCalled();
  });

  it('the finished threshold is the setting: 0.6 finishes at a threshold of 0.5 and not 0.7', async () => {
    const at = async (turnComplete: number) => {
      const h = harness(
        { turn: { label: 'Smart Turn', probability: async () => 0.6 } },
        {
          turnComplete,
        },
      );
      h.quiet(200);
      h.say(1000);
      h.quiet(300);
      await flush();
      await flush();
      return h.sent;
    };
    expect(await at(0.5)).toEqual(['hello there friend']);
    expect(await at(0.7)).toEqual([]);
  });

  it('the pause before Smart Turn is asked is the setting', async () => {
    const asked = async (pauseMs: number) => {
      const h = harness({}, { pauseMs });
      h.quiet(200);
      h.say(1000);
      h.quiet(400);
      await flush();
      await flush();
      return (h.engines.turn.probability as ReturnType<typeof vi.fn>).mock.calls.length;
    };
    expect(await asked(200)).toBe(1);
    expect(await asked(700)).toBe(0);
  });

  it('logs every Smart Turn verdict with its score, the threshold and what it did', async () => {
    const answers = [0.3, 0.85];
    const lines: string[] = [];
    const h = harness(
      { turn: { label: 'Smart Turn', probability: async () => answers.shift() ?? 0.9 } },
      { turnComplete: 0.8, onTiming: (l) => lines.push(l) },
    );
    h.quiet(200);
    h.say(1000);
    h.quiet(300);
    await flush();
    h.say(500);
    h.quiet(300);
    await flush();
    await flush();
    const checks = lines.filter((l) => /^u\d+ turn check/.test(l));
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatch(
      /^u1 turn check 0\.30 \(finished at 0\.8\) after \d+\.\ds, took \d+ms: still listening$/,
    );
    expect(checks[1]).toMatch(
      /^u1 turn check 0\.85 \(finished at 0\.8\) after \d+\.\ds, took \d+ms: sent$/,
    );
  });

  it('logs the quiet-end path and speech that starts again before the reply, per utterance', async () => {
    const lines: string[] = [];
    let clock = 0;
    const h = harness(
      { turn: { label: 'Smart Turn', probability: async () => 0.1 } },
      { turnEndQuietMs: 1000, onTiming: (l) => lines.push(l), now: () => clock },
    );
    h.quiet(200);
    h.say(1000);
    h.quiet(1200);
    await flush();
    await flush();
    await flush();
    expect(h.sent).toEqual(['hello there friend']);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^u1 turn ended by 1000ms of quiet after \d\.\ds \(1 Smart Turn check, last 0\.10, \d+ms of speech\)$/,
      ),
    );
    expect(lines).toContainEqual(expect.stringMatching(/^u1 transcribe .*: "hello there friend"$/));
    clock = 700;
    h.say(300);
    await flush();
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^u2 speech started \(vad 0\.90\), 700ms after u1 was sent and before its reply began$/,
      ),
    );
  });

  describe('a call moved mid-reply (spec/07 § A call can move between devices)', () => {
    const reply =
      'The first sentence is long enough to stand alone. The second one is also quite long enough.';
    const second = reply.indexOf('The second');

    it('reports where reading would carry on: the start of the piece playing, then the end', async () => {
      const at: ReadingAt[] = [];
      const h = harness({}, { onReading: (a) => at.push(a) });
      h.call.agentText(7, reply, true);
      await flush();
      await flush();
      expect(at).toEqual([{ seq: 7, offset: 0 }]);
      h.plays.shift()!();
      await flush();
      await flush();
      expect(at.at(-1)).toEqual({ seq: 7, offset: second });
      h.plays.shift()!();
      await flush();
      await flush();
      expect(at.at(-1)).toEqual({ seq: 7, offset: reply.length });
    });

    it('starts from the sentence the old device was saying, and reads nothing before it', async () => {
      const h = harness({}, { readFrom: { seq: 7, offset: second } });
      h.call.agentText(5, 'An older reply that was already heard.', true);
      h.call.agentText(7, reply, true);
      await flush();
      await flush();
      expect(h.played).toEqual(['The second one is also quite long enough.']);
    });
  });

  describe('a reply that is not read says so', () => {
    it('a reading position ahead of the chat fails visibly and in the log, not silently', async () => {
      const lines: string[] = [];
      const h = harness({}, { readFrom: { seq: 5000, offset: 0 }, onTiming: (l) => lines.push(l) });
      h.call.agentText(131, 'Here is the new draft for Eleanor.', true);
      await flush();
      await flush();
      expect(h.played).toEqual([]);
      expect(h.call.status().failure).toMatch(/Reading position — this reply \(message 131\)/);
      expect(lines.some((l) => l.includes('reply message 131 not read'))).toBe(true);
    });

    it('a reply with nothing speakable is logged as such', async () => {
      const lines: string[] = [];
      const h = harness({}, { onTiming: (l) => lines.push(l) });
      h.call.agentText(3, '| a | b |\n|---|---|\n| 1 | 2 |\n', true);
      await flush();
      await flush();
      expect(h.played).toEqual([]);
      expect(
        lines.some((l) => l.includes('reply message 3 not read: nothing in it is speakable')),
      ).toBe(true);
    });

    it('a failed voice is written to the log with the engine', async () => {
      const lines: string[] = [];
      const h = harness(
        {
          tts: {
            label: 'Chatterbox',
            prepare: async () => {
              throw new Error('DeepInfra returned 402');
            },
          },
        },
        { onTiming: (l) => lines.push(l) },
      );
      h.call.agentText(1, 'Done.', true);
      await flush();
      await flush();
      expect(lines).toContain('failure: Chatterbox — DeepInfra returned 402');
    });
  });

  it('utterances are sent in the order spoken even when reads finish out of order', async () => {
    let n = 0;
    const resolvers: Array<(t: string) => void> = [];
    const h = harness({
      stt: {
        label: 'Groq Whisper',
        transcribe: () => new Promise<string>((r) => resolvers.push(r)),
      },
    });
    h.quiet(200);
    h.say(1200);
    h.quiet(800);
    await flush();
    h.say(1200);
    h.quiet(800);
    await flush();
    expect(resolvers.length).toBe(2);
    resolvers[1]!(`second thing ${++n}`);
    resolvers[0]!('first thing to say');
    await flush();
    await flush();
    expect(h.sent).toEqual(['first thing to say', 'second thing 1']);
  });

  it('a failed engine shows naming it, the call stays open, and its next success clears it', async () => {
    let fail = true;
    const said: string[] = [];
    const h = harness(
      {
        stt: {
          label: 'Groq Whisper',
          transcribe: async () => {
            if (fail) throw new EngineError('rate limited', 864_000);
            return 'it worked this time';
          },
        },
      },
      { onProblem: (s) => said.push(s) },
    );
    h.quiet(200);
    h.say(1200);
    h.quiet(800);
    await flush();
    await flush();
    expect(h.call.status().failure).toBe('Groq Whisper — rate limited · back in 14 minutes');
    expect(said).toEqual(['I didn’t catch that. Groq Whisper: rate limited, back in 14 minutes.']);
    expect(h.sent).toEqual([]);
    // Each utterance lost to it is said, so the person knows to stop talking.
    h.say(1200);
    h.quiet(800);
    await flush();
    await flush();
    expect(said).toHaveLength(2);
    fail = false;
    h.say(1200);
    h.quiet(800);
    await flush();
    await flush();
    expect(h.sent).toEqual(['it worked this time']);
    expect(h.call.status().failure).toBeNull();
  });

  it('a short rate limit holds the words and asks again, saying so once', async () => {
    vi.useFakeTimers();
    try {
      let refusals = 2;
      const said: string[] = [];
      const h = harness(
        {
          stt: {
            label: 'Groq Whisper',
            transcribe: async () => {
              if (refusals-- > 0) throw new EngineError('rate limited', 6000);
              return 'held and sent';
            },
          },
        },
        { onProblem: (s) => said.push(s) },
      );
      h.quiet(200);
      h.say(1200);
      h.quiet(800);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.call.status().failure).toBe('Groq Whisper — rate limited · trying again');
      expect(said).toEqual(['Groq Whisper: rate limited, trying again.']);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(h.sent).toEqual(['held and sent']);
      expect(h.call.status().failure).toBeNull();
      expect(said).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an engine failing over and over is said once', async () => {
    const said: string[] = [];
    const h = harness(
      {
        vad: {
          label: 'Silero VAD',
          probability: async () => {
            throw new Error('the model did not load');
          },
          reset() {},
        },
      },
      { onProblem: (s) => said.push(s) },
    );
    h.say(400);
    await flush();
    await flush();
    expect(said).toEqual(['Silero VAD: the model did not load.']);
  });

  describe('the agent-working sound (spec/07 § Call sounds)', () => {
    it('plays while the agent works and the call is silent, off while it speaks, on again after if work goes on', async () => {
      const sound: boolean[] = [];
      const h = harness({}, { onWorkingSound: (on) => sound.push(on) });
      h.call.setAgentWorking(true, 500);
      expect(sound).toEqual([true]);
      // A reply sentence is read while the tools are still running.
      h.call.agentText(1, 'Starting the long tool now, and this is long enough to speak.', true);
      await flush();
      await flush();
      expect(h.call.status().line).toBe('speaking');
      expect(sound).toEqual([true, false]);
      h.plays[0]!();
      await flush();
      await flush();
      // The speech ended and the agent is still working: the sound is back.
      expect(h.call.status().line).toBe('working');
      expect(sound).toEqual([true, false, true]);
      h.call.setAgentWorking(false);
      expect(sound).toEqual([true, false, true, false]);
      h.call.end();
    });

    it('plays for work that starts with no speech at all', () => {
      const sound: boolean[] = [];
      const h = harness({}, { onWorkingSound: (on) => sound.push(on) });
      h.call.setAgentWorking(true, 500);
      h.call.setAgentWorking(true, 500);
      expect(sound).toEqual([true]);
      h.call.end();
    });

    it('stops when the call ends while the agent is working', () => {
      const sound: boolean[] = [];
      const h = harness({}, { onWorkingSound: (on) => sound.push(on) });
      h.call.setAgentWorking(true, 500);
      h.call.end();
      expect(sound).toEqual([true, false]);
    });

    it('writes each change to the call trace', () => {
      const lines: string[] = [];
      const h = harness({}, { onTiming: (l) => lines.push(l) });
      h.call.setAgentWorking(true, 500);
      h.call.setAgentWorking(false);
      expect(lines).toContain('working sound on');
      expect(lines).toContain('working sound off');
      h.call.end();
    });

    it('is the rule: working and not speaking', () => {
      expect(agentWorkingSound({ line: 'working', workingSince: 1 })).toBe(true);
      expect(agentWorkingSound({ line: 'sending', workingSince: 1 })).toBe(true);
      expect(agentWorkingSound({ line: 'speaking', workingSince: 1 })).toBe(false);
      expect(agentWorkingSound({ line: 'listening', workingSince: null })).toBe(false);
    });
  });

  it('traces each tool call and result once', () => {
    const lines: string[] = [];
    const seen = new Set<string>();
    const call = { note: (l: string) => lines.push(l) };
    const list = [
      { seq: 1, kind: 'message', role: 'assistant', content: 'hi' },
      { seq: 2, kind: 'tool_call', tool: 'Bash', callId: 'a' },
    ];
    traceAgentTools(call, list, seen);
    traceAgentTools(call, list, seen);
    traceAgentTools(
      call,
      [...list, { seq: 3, kind: 'tool_result', tool: 'Bash', callId: 'a' }],
      seen,
    );
    expect(lines).toEqual(['agent started Bash', 'agent finished Bash']);
  });

  it('the agent working shows on the line until the reply, which is read aloud piece by piece', async () => {
    const h = harness();
    h.call.setAgentWorking(true, 500);
    expect(h.call.status()).toMatchObject({ line: 'working', workingSince: 500 });
    h.call.setAgentWorking(false);
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And here is the second one.',
      true,
    );
    await flush();
    await flush();
    expect(h.played).toEqual(['This first sentence is long enough to be spoken on its own.']);
    expect(h.call.status().line).toBe('speaking');
    // The next piece was made while the first played.
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(2);
    h.plays[0]!();
    await flush();
    await flush();
    expect(h.played[1]).toBe('And here is the second one.');
    h.plays[1]!();
    await flush();
    await flush();
    expect(h.call.status().line).toBe('listening');
  });

  it('times each stage of a turn, from the words read to the first sound of the reply', async () => {
    let clock = 0;
    const lines: string[] = [];
    const engines: DirectCallEngines = {
      stt: {
        label: 'Groq Whisper',
        transcribe: async () => {
          clock += 400;
          return 'what time is it';
        },
      },
      tts: {
        label: 'Chatterbox',
        prepare: async () => {
          clock += 900;
          return { play: () => new Promise<void>(() => {}), stop: () => {} };
        },
      },
      turn: { label: 'Smart Turn', probability: async () => 0.9 },
      vad: fakeVad(),
    };
    const call = startDirectCall(
      engines,
      {
        sendTurn: async () => {
          clock += 100;
        },
        now: () => clock,
        onTiming: (l) => void (l.startsWith('line ') || lines.push(l)),
      },
      () => {},
    );
    frames(200, false).forEach((f) => call.pushPcm(f));
    frames(1000, true).forEach((f) => call.pushPcm(f));
    frames(800, false).forEach((f) => call.pushPcm(f));
    for (let i = 0; i < 5; i++) await flush();
    clock += 3000;
    call.agentText(1, 'It is', false);
    clock += 500;
    call.agentText(1, 'It is three o’clock in the afternoon right now. More', false);
    for (let i = 0; i < 5; i++) await flush();
    expect(lines).toEqual([
      'u1 speech started (vad 0.90)',
      expect.stringMatching(/^u1 paused after \d\.\ds of audio, \d+ms of it speech \(check 1\)$/),
      expect.stringMatching(
        /^u1 turn check 0\.90 \(finished at 0\.5\) after \d+\.\ds, took \d+ms: sent$/,
      ),
      expect.stringMatching(/^u1 transcribe 400ms for \d\.\ds of audio, peak -\d+dBFS: "/),
      'u1 send 100ms; 500ms from the end of speech',
      'u1 reply text 3000ms after the turn was sent',
      "first sentence 500ms after the reply's first text",
      'speak 900ms to first audio for 47 characters',
      'u1 first sound 4400ms after the turn was sent',
    ]);
  });

  it('traces speech too short to count as dropped, and a clip that read as no words', async () => {
    const lines: string[] = [];
    const h = harness(
      { stt: { label: 'Groq Whisper', transcribe: async () => '' } },
      { onTiming: (l) => lines.push(l) },
    );
    h.engines.vad = fakeVad();
    const call = startDirectCall(
      h.engines,
      { sendTurn: async () => {}, onTiming: (l) => lines.push(l) },
      () => {},
    );
    frames(60, true).forEach((f) => call.pushPcm(f));
    frames(1000, false).forEach((f) => call.pushPcm(f));
    for (let i = 0; i < 5; i++) await flush();
    expect(lines).toContain('u1 speech started (vad 0.90)');
    expect(lines).toContainEqual(
      expect.stringMatching(/^u1 speech dropped: \d+ms of speech is under the \d+ms minimum$/),
    );
    lines.length = 0;
    frames(1000, true).forEach((f) => call.pushPcm(f));
    frames(1200, false).forEach((f) => call.pushPcm(f));
    for (let i = 0; i < 5; i++) await flush();
    expect(lines).toContainEqual(expect.stringMatching(/of audio, peak -\d+dBFS, no words$/));
  });

  it('logs each change of what the line is doing, with how long the last one lasted', async () => {
    let clock = 0;
    const lines: string[] = [];
    const call = startDirectCall(
      { ...harness().engines, vad: fakeVad() },
      { sendTurn: async () => {}, now: () => clock, onTiming: (l) => lines.push(l) },
      () => {},
    );
    clock = 500;
    frames(1000, true).forEach((f) => call.pushPcm(f));
    for (let i = 0; i < 5; i++) await flush();
    clock = 1500;
    frames(800, false).forEach((f) => call.pushPcm(f));
    for (let i = 0; i < 5; i++) await flush();
    expect(lines.filter((l) => l.startsWith('line '))).toEqual([
      'line listening for 500ms, now hearing',
      'line hearing for 1000ms, now sending',
      'line sending for 0ms, now listening',
    ]);
  });

  describe('a piece that never finishes playing', () => {
    const stalled = (audioMs: number): PreparedSpeech => ({
      play: () => new Promise<void>(() => {}),
      stop: vi.fn(),
      audioMs: Promise.resolve(audioMs),
    });

    it('fails visibly naming the voice once its audio length plus the margin has passed', async () => {
      vi.useFakeTimers();
      try {
        const piece = stalled(2000);
        const h = harness({
          tts: { label: 'Kokoro', prepare: async () => piece },
        });
        h.call.agentText(1, 'This sentence is long enough to be read on its own.', true);
        await vi.advanceTimersByTimeAsync(2000 + PLAY_MARGIN_MS - 1);
        expect(h.call.status().failure).toBeNull();
        expect(h.call.status().line).toBe('speaking');
        await vi.advanceTimersByTimeAsync(1);
        expect(h.call.status().failure).toMatch(/^Kokoro — playback did not finish/);
        expect(h.call.status().line).toBe('listening');
        expect(piece.stop).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a piece that finishes in time is not failed afterwards', async () => {
      vi.useFakeTimers();
      try {
        const h = harness({
          tts: {
            label: 'Kokoro',
            prepare: async () => ({ ...stalled(1000), play: async () => {} }),
          },
        });
        h.call.agentText(1, 'This sentence is long enough to be read on its own.', true);
        await vi.advanceTimersByTimeAsync(1000 + PLAY_MARGIN_MS * 2);
        expect(h.call.status().failure).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('barge-in: speech while reading stops it and the rest is not read', async () => {
    const h = harness();
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And here is the second one.',
      true,
    );
    await flush();
    await flush();
    expect(h.played.length).toBe(1);
    h.quiet(100);
    h.say(300);
    await flush();
    await flush();
    // The sentence playing is stopped, and the one made ahead of it is discarded.
    expect(h.stopped).toEqual([
      'This first sentence is long enough to be spoken on its own.',
      'And here is the second one.',
    ]);
    expect(h.played.length).toBe(1);
    expect(h.call.status().line).toBe('hearing');
  });

  it('speaks each sentence as it completes while the reply streams, in order', async () => {
    const h = harness();
    h.call.agentText(1, 'This first sentence is long enough to be spoken on its own', false);
    await flush();
    expect(h.engines.tts.prepare).not.toHaveBeenCalled();
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And he',
      false,
    );
    await flush();
    await flush();
    expect(h.played).toEqual(['This first sentence is long enough to be spoken on its own.']);
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(1);
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And here is the second one. Tail',
      false,
    );
    await flush();
    // The second sentence is made while the first plays, but not played over it.
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(2);
    expect(h.played.length).toBe(1);
    h.plays[0]!();
    await flush();
    await flush();
    expect(h.played[1]).toBe('And here is the second one.');
    h.plays[1]!();
    await flush();
    // The last words are read once the message is final.
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And here is the second one. Tail end.',
      true,
    );
    await flush();
    await flush();
    expect(h.played[2]).toBe('Tail end.');
  });

  it('does not read a code block, or a numbered list marker, before it is whole', async () => {
    const h = harness();
    h.call.agentText(
      1,
      'Here is the plan for the day:\n1. Wake and ```ts\nconst x = 1; y. z',
      false,
    );
    await flush();
    await flush();
    expect(h.played).toEqual(['Here is the plan for the day:']);
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(1);
  });

  it('barge-in drops queued sentences and the rest of that message, not the next one', async () => {
    const h = harness();
    const text =
      'This first sentence is long enough to be spoken on its own. And here is the second one. ';
    h.call.agentText(1, text, false);
    await flush();
    await flush();
    h.quiet(100);
    h.say(300);
    await flush();
    await flush();
    expect(h.stopped).toContain('This first sentence is long enough to be spoken on its own.');
    h.call.agentText(1, `${text}More of the same message. `, false);
    await flush();
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(2);
    expect(h.played.length).toBe(1);
    h.call.agentText(2, 'A fresh answer to what was just said.', true);
    await flush();
    await flush();
    expect(h.played[1]).toBe('A fresh answer to what was just said.');
  });

  it('a failed voice shows naming the text-to-speech engine', async () => {
    const h = harness({
      tts: {
        label: 'ElevenLabs',
        prepare: async () => {
          throw new Error('no ElevenLabs key is set on this host');
        },
      },
    });
    h.call.agentText(1, 'Done.', true);
    await flush();
    await flush();
    expect(h.call.status().failure).toBe('ElevenLabs — no ElevenLabs key is set on this host');
  });

  it("announce says the call's own line in the call's voice, once, without a reading position", async () => {
    const readings: Array<{ seq: number; offset: number }> = [];
    const h = harness({}, { onReading: (at) => readings.push(at) });
    h.call.announce('Switched to Garden');
    await flush();
    await flush();
    expect(h.engines.tts.prepare).toHaveBeenCalledTimes(1);
    expect(h.played).toEqual(['Switched to Garden']);
    h.plays.forEach((r) => r());
    await flush();
    expect(readings).toEqual([]);
  });

  it('a failed announcement shows naming the voice engine', async () => {
    const h = harness({
      tts: {
        label: 'Chatterbox',
        prepare: async () => {
          throw new Error('DeepInfra is not reachable');
        },
      },
    });
    h.call.announce('Switched to Garden');
    await flush();
    await flush();
    expect(h.call.status().failure).toBe('Chatterbox — DeepInfra is not reachable');
  });

  it('loud noise the model does not call speech is never read or sent', async () => {
    const vad = { ...fakeVad(), probability: async () => 0.1 };
    const h = harness({ vad });
    h.say(5000);
    h.quiet(4000);
    await flush();
    expect(h.engines.stt.transcribe).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    expect(h.call.status().line).toBe('listening');
  });

  it('a Silero VAD that fails is named, the call stays open, and nothing else decides', async () => {
    const vad = {
      ...fakeVad(),
      probability: async () => {
        throw new Error('the server has no Silero VAD model');
      },
    };
    const h = harness({ vad });
    h.say(1500);
    h.quiet(4000);
    await flush();
    expect(h.call.status().failure).toBe('Silero VAD — the server has no Silero VAD model');
    expect(h.engines.stt.transcribe).not.toHaveBeenCalled();
  });

  it('a click shorter than the minimum speech does not stop a reply being read', async () => {
    const h = harness();
    h.call.agentText(
      1,
      'This first sentence is long enough to be spoken on its own. And here is the second one.',
      true,
    );
    await flush();
    await flush();
    h.quiet(100);
    h.say(100);
    h.quiet(300);
    await flush();
    await flush();
    expect(h.stopped).toEqual([]);
    expect(h.call.status().line).toBe('speaking');
  });

  it('speech shorter than the interrupt setting does not stop a reply; longer does', async () => {
    const h = harness({}, { interruptMinSpeechMs: 600 });
    h.call.agentText(1, 'This first sentence is long enough to be spoken on its own.', true);
    await flush();
    await flush();
    h.say(400);
    await flush();
    expect(h.stopped).toEqual([]);
    h.say(400);
    await flush();
    expect(h.stopped).toHaveLength(1);
  });

  it('the turn-end quiet is the setting: the turn is sent after it though Smart Turn says unfinished', async () => {
    const h = harness(
      { turn: { label: 'Smart Turn', probability: async () => 0.1 } },
      { turnEndQuietMs: 1000 },
    );
    h.say(1500);
    h.quiet(800);
    await flush();
    expect(h.sent).toEqual([]);
    h.quiet(400);
    await flush();
    await flush();
    expect(h.sent).toEqual(['hello there friend']);
  });

  it('with the quiet off, Smart Turn saying unfinished is never overridden, however long the quiet', async () => {
    const h = harness(
      { turn: { label: 'Smart Turn', probability: async () => 0.1 } },
      { turnEndQuietMs: Infinity },
    );
    h.say(1500);
    h.quiet(60_000);
    await flush();
    await flush();
    expect(h.sent).toEqual([]);
  });

  it('muted or ended, nothing is heard or sent', async () => {
    const h = harness();
    h.call.setMuted(true);
    h.quiet(200);
    h.say(1200);
    h.quiet(4000);
    await flush();
    expect(h.sent).toEqual([]);
    h.call.setMuted(false);
    h.call.end();
    h.say(1200);
    h.quiet(4000);
    await flush();
    expect(h.sent).toEqual([]);
  });
});

describe('cloud engines', () => {
  it('base64 round-trips every byte length', async () => {
    const { bytesToBase64, base64ToBytes } = await import('../src/direct-call-runtime.js');
    for (const n of [0, 1, 2, 3, 4, 5, 255]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 255);
      const b64 = bytesToBase64(bytes);
      expect(b64).toBe(Buffer.from(bytes).toString('base64'));
      expect([...base64ToBytes(b64)]).toEqual([...bytes]);
    }
  });

  it('read and speak through the chat’s host, on the chosen engine', async () => {
    const { cloudSpeechToText, cloudTextToSpeech, newDirectCallMeter, reportDirectCallEnd } =
      await import('../src/direct-call-runtime.js');
    const shown: unknown[] = [];
    const meter = newDirectCallMeter((c) => shown.push(c));
    const posts: [string, Record<string, unknown>][] = [];
    const post = async <T>(path: string, body: object): Promise<T> => {
      posts.push([path, body as Record<string, unknown>]);
      return (
        path.endsWith('transcribe')
          ? { transcript: 'hi', costUsd: 0.001 }
          : {
              pcmBase64: Buffer.from([1, 0, 2, 0]).toString('base64'),
              sampleRate: 24000,
              costUsd: 0.002,
            }
      ) as T;
    };
    const stt = cloudSpeechToText({ post, chatId: 'c1', engine: 'groq', model: 'm', meter });
    expect(stt.label).toBe('Groq Whisper');
    expect(await stt.transcribe(new Int16Array(8000))).toBe('hi');
    const wav = Buffer.from(posts[0]![1]['audioBase64'] as string, 'base64');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    let got: Int16Array | null = null;
    const tts = cloudTextToSpeech({
      post,
      chatId: 'c1',
      engine: 'openai',
      model: 'tts-1',
      voice: 'alloy',
      sound: { speed: 1 },
      meter,
      play: (pcm) => {
        got = pcm;
        return { play: async () => {}, stop: () => {} };
      },
    });
    await tts.prepare('Hello.');
    expect(posts[1]).toEqual([
      '/api/voice/direct/speak',
      {
        chatId: 'c1',
        engine: 'openai',
        model: 'tts-1',
        voice: 'alloy',
        sound: { speed: 1 },
        text: 'Hello.',
      },
    ]);
    expect([...got!]).toEqual([1, 2]);
    // spec/07 § Call cost — what was sent is counted, and reported when the call ends.
    expect(meter).toMatchObject({
      utteranceSeconds: [0.5],
      ttsRequests: 1,
      ttsCharacters: 6,
      costUsd: 0.003,
      unpriced: false,
    });
    // The bar is told the running cost as each request lands, exact while all are priced.
    expect(shown).toEqual([
      { usd: 0.001, estimate: false },
      { usd: 0.003, estimate: false },
    ]);
    await reportDirectCallEnd({
      post,
      chatId: 'c1',
      callId: 'call-1',
      startedAt: 5,
      call: {
        stt: { engine: 'groq', where: 'cloud', model: 'm' },
        tts: { engine: 'openai', where: 'cloud', model: 'tts-1', voice: 'alloy', sound: {} },
      },
      meter,
    });
    expect(posts[2]).toEqual([
      '/api/voice/direct/end',
      {
        chatId: 'c1',
        callId: 'call-1',
        startedAt: 5,
        usage: {
          stt: { engine: 'groq', model: 'm', utteranceSeconds: [0.5] },
          tts: { engine: 'openai', model: 'tts-1', requests: 1, characters: 6 },
        },
      },
    ]);
  });

  it('reports the seconds of audio only for an engine billed by it (Gemini)', async () => {
    const { cloudTextToSpeech, newDirectCallMeter, reportDirectCallEnd } =
      await import('../src/direct-call-runtime.js');
    const posts: [string, object][] = [];
    const post = async <T>(path: string, body: object): Promise<T> => {
      posts.push([path, body]);
      // 12,000 samples at 24 kHz: half a second.
      return {
        pcmBase64: Buffer.from(new Int16Array(12_000).buffer).toString('base64'),
        sampleRate: 24_000,
        costUsd: 0,
      } as T;
    };
    const meter = newDirectCallMeter();
    const tts = cloudTextToSpeech({
      post,
      chatId: 'c1',
      engine: 'gemini',
      model: 'gemini-3.8-flash-tts',
      voice: 'Kore',
      sound: {},
      meter,
      play: () => ({ play: async () => undefined, stop: () => undefined }),
    });
    await tts.prepare('Hello.');
    const call = {
      stt: { engine: 'groq' as const, where: 'cloud' as const, model: 'm' },
      tts: {
        engine: 'gemini' as const,
        where: 'cloud' as const,
        model: 'gemini-3.8-flash-tts',
        voice: 'Kore',
        sound: {},
      },
    };
    await reportDirectCallEnd({ post, chatId: 'c1', callId: 'call-1', startedAt: 1, call, meter });
    expect(posts[1]![1]).toMatchObject({ usage: { tts: { audioSeconds: 0.5 } } });
    await reportDirectCallEnd({
      post,
      chatId: 'c1',
      callId: 'call-1',
      startedAt: 1,
      call: { ...call, tts: { ...call.tts, engine: 'cartesia' } },
      meter,
    });
    expect(posts[2]![1]).not.toMatchObject({ usage: { tts: { audioSeconds: expect.anything() } } });
  });

  it('tells the chat’s host a direct call opened', async () => {
    const { reportDirectCallStart } = await import('../src/direct-call-runtime.js');
    const posts: [string, object][] = [];
    await reportDirectCallStart({
      post: async <T>(path: string, body: object) => {
        posts.push([path, body]);
        return undefined as T;
      },
      chatId: 'c1',
      callId: 'call-1',
    });
    expect(posts).toEqual([['/api/voice/direct/start', { chatId: 'c1', callId: 'call-1' }]]);
  });

  it('a request the host has no price for leaves the cost as what is known, marked an estimate', async () => {
    const { cloudSpeechToText, cloudTextToSpeech, newDirectCallMeter, directCallCost } =
      await import('../src/direct-call-runtime.js');
    const meter = newDirectCallMeter();
    const post = async <T>(path: string): Promise<T> =>
      (path.endsWith('transcribe')
        ? { transcript: 'hi', costUsd: null }
        : { pcmBase64: 'AQA=', sampleRate: 24000, costUsd: 0.004 }) as T;
    await cloudSpeechToText({
      post,
      chatId: 'c1',
      engine: 'elevenlabs',
      model: 'scribe_v2',
      meter,
    }).transcribe(new Int16Array(10));
    await cloudTextToSpeech({
      post,
      chatId: 'c1',
      engine: 'openai',
      model: 'tts-1',
      voice: 'alloy',
      sound: {},
      meter,
      play: () => ({ play: async () => {}, stop: () => {} }),
    }).prepare('Hi.');
    expect(directCallCost(meter)).toEqual({ usd: 0.004, estimate: true });
  });

  it('a failed request is not counted', async () => {
    const { cloudSpeechToText, newDirectCallMeter } = await import('../src/direct-call-runtime.js');
    const meter = newDirectCallMeter();
    const post = async <T>(): Promise<T> => {
      throw new Error('HTTP 502');
    };
    const stt = cloudSpeechToText({ post, chatId: 'c1', engine: 'groq', model: 'm', meter });
    await expect(stt.transcribe(new Int16Array(10))).rejects.toThrow('502');
    expect(meter.utteranceSeconds).toEqual([]);
  });
});

describe('feedAgentReply', () => {
  it('reads assistant messages after the baseline, whole or streaming, and nothing else, keyed by seq', async () => {
    const h = harness();
    const said: Array<[number, string, boolean]> = [];
    const call = {
      agentText: (k: number, t: string, f: boolean) => (
        said.push([k, t, f]),
        h.call.agentText(k, t, f)
      ),
    };
    feedAgentReply(
      call,
      [
        { seq: 1, kind: 'message', role: 'assistant', content: 'Old.' },
        { seq: 5, kind: 'tool_call' },
        { seq: 6, kind: 'message', role: 'user', content: 'Mine.' },
        { seq: 7, kind: 'message', role: 'assistant', content: 'Streaming now.', streaming: true },
      ],
      4,
    );
    expect(said).toEqual([[7, 'Streaming now.', false]]);
    feedAgentReply(call, undefined, 0);
    expect(said.length).toBe(1);
  });
});

describe('replyStartSeq', () => {
  const list = [
    { seq: 1, kind: 'message', role: 'user', content: 'hi' },
    { seq: 2, kind: 'message', role: 'assistant', content: 'hello' },
    { seq: 3, kind: 'message', role: 'user', content: 'how do I cut pine' },
    { seq: 4, kind: 'tool', content: '' },
    { seq: 5, kind: 'message', role: 'assistant', content: 'Score it', streaming: true },
  ];
  it('an idle chat starts after its last entry', () => {
    expect(replyStartSeq(list, false, 5)).toBe(5);
  });
  it('a chat mid-reply starts after the turn being answered, so the reply is read whole', () => {
    expect(replyStartSeq(list, true, 5)).toBe(3);
    const read: string[] = [];
    feedAgentReply({ agentText: (_i, t) => read.push(t) }, list, replyStartSeq(list, true, 5));
    expect(read).toEqual(['Score it']);
  });
  it('a chat whose transcript has not loaded starts after its last seq, so its history is not read', () => {
    expect(replyStartSeq([], false, 21000)).toBe(21000);
    expect(replyStartSeq([], true, 21000)).toBe(21000);
  });
});

describe('cloud speech streamed to the device', () => {
  type Line = Record<string, unknown>;
  const chunk = (...samples: number[]): Line => ({
    pcmBase64: Buffer.from(Int16Array.from(samples).buffer).toString('base64'),
    sampleRate: 24000,
  });
  /** A streamed answer the test feeds a line at a time. */
  function feed() {
    const queue: Array<Line | Error> = [];
    let wake: (() => void) | null = null;
    const signalRef: { signal?: AbortSignal } = {};
    const post = (_path: string, body: object, signal: AbortSignal) => {
      signalRef.signal = signal;
      void body;
      return (async function* () {
        for (;;) {
          while (queue.length === 0) {
            await new Promise<void>((r, rej) => {
              wake = r;
              signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
            });
          }
          const next = queue.shift()!;
          if (next instanceof Error) throw next;
          yield next;
          if (next['done'] === true) return;
        }
      })();
    };
    return {
      post,
      push(...l: Array<Line | Error>) {
        queue.push(...l);
        wake?.();
      },
      signal: () => signalRef.signal!,
    };
  }
  function player() {
    const log: string[] = [];
    let finish: (() => void) | null = null;
    return {
      log,
      endPlayback: () => finish?.(),
      stream: {
        open: (rate: number) => {
          log.push(`open ${rate}`);
          return {
            write: (pcm: Int16Array) => void log.push(`write ${[...pcm].join(',')}`),
            finish: () =>
              new Promise<void>((r) => {
                log.push('finish');
                finish = r;
              }),
            stop: () => {
              log.push('stop');
              finish?.();
            },
          };
        },
      },
    };
  }
  async function make() {
    const { cloudTextToSpeech, newDirectCallMeter } = await import('../src/direct-call-runtime.js');
    const f = feed();
    const p = player();
    const meter = newDirectCallMeter();
    const tts = cloudTextToSpeech({
      post: (async () => ({})) as never,
      chatId: 'c1',
      engine: 'openai',
      model: 'tts-1',
      voice: 'alloy',
      sound: {},
      meter,
      stream: { post: f.post, player: p.stream },
    });
    return { tts, f, p, meter };
  }

  it('a piece is ready at its first chunk and plays the rest as it arrives', async () => {
    const { tts, f, p, meter } = await make();
    f.push(chunk(1, 2));
    const piece = await tts.prepare('Hello.');
    expect(meter).toMatchObject({ ttsRequests: 1, ttsCharacters: 6 });
    const playing = piece.play();
    await flush();
    expect(p.log).toEqual(['open 24000', 'write 1,2']);
    f.push(chunk(3));
    await flush();
    expect(p.log).toContain('write 3');
    f.push({ done: true, costUsd: 0.01 });
    await flush();
    expect(p.log.at(-1)).toBe('finish');
    p.endPlayback();
    await playing;
    expect(meter.costUsd).toBe(0.01);
    expect(meter.unpriced).toBe(false);
    expect(meter.ttsAudioSeconds).toBeCloseTo(3 / 24000);
  });

  it('a prefetched piece buffers its chunks until its turn, then plays them in order', async () => {
    const { tts, f, p } = await make();
    f.push(chunk(1), chunk(2), { done: true, costUsd: null });
    const piece = await tts.prepare('Later.');
    await flush();
    expect(p.log).toEqual([]);
    const playing = piece.play();
    await flush();
    expect(p.log).toEqual(['open 24000', 'write 1', 'write 2', 'finish']);
    p.endPlayback();
    await playing;
  });

  it('stopping hangs up on the stream, stops the player and leaves the price unknown', async () => {
    const { tts, f, p, meter } = await make();
    f.push(chunk(1));
    const piece = await tts.prepare('Hello.');
    const playing = piece.play();
    await flush();
    piece.stop();
    await playing;
    expect(f.signal().aborted).toBe(true);
    expect(p.log).toContain('stop');
    expect(meter.unpriced).toBe(true);
    piece.stop();
  });

  it('a stream that dies part-way fails play with the reason', async () => {
    const { tts, f } = await make();
    f.push(chunk(1));
    const piece = await tts.prepare('Hello.');
    const playing = piece.play();
    await flush();
    f.push({ error: { code: 'engine_failed', message: 'connection reset' } });
    await expect(playing).rejects.toThrow('connection reset');
  });

  it('a stream that died before its turn fails when played, not before', async () => {
    const { tts, f } = await make();
    f.push(chunk(1), new Error('socket closed'));
    const piece = await tts.prepare('Hello.');
    await flush();
    await expect(piece.play()).rejects.toThrow('socket closed');
  });

  it('an engine that fails before any audio fails prepare', async () => {
    const { tts, f } = await make();
    f.push({ error: { code: 'key_missing', message: 'The account has no OpenAI key' } });
    await expect(tts.prepare('Hello.')).rejects.toThrow('no OpenAI key');
    const { tts: empty, f: f2 } = await make();
    f2.push({ done: true, costUsd: null });
    await expect(empty.prepare('Hello.')).rejects.toThrow('no audio');
  });

  it('asks the server to stream, and a call names the engine when its stream dies', async () => {
    const { cloudTextToSpeech, newDirectCallMeter } = await import('../src/direct-call-runtime.js');
    const bodies: object[] = [];
    const meter = newDirectCallMeter();
    const tts = cloudTextToSpeech({
      post: (async () => ({})) as never,
      chatId: 'c1',
      engine: 'openai',
      model: 'tts-1',
      voice: 'alloy',
      sound: {},
      meter,
      stream: {
        post: (_p, body) => {
          bodies.push(body);
          return (async function* () {
            yield chunk(1);
            throw new Error('the audio stream ended without finishing');
          })();
        },
        player: player().stream,
      },
    });
    const h = harness({ tts });
    h.call.agentText(0, 'Hello there.', true);
    await flush();
    await flush();
    expect(bodies[0]).toMatchObject({ stream: true, engine: 'openai', text: 'Hello there.' });
    expect(h.statuses.at(-1)?.failure).toMatch(/^OpenAI — the audio stream ended/);
  });

  it('reports a streamed piece’s time to first audio and then to all of it', async () => {
    const { cloudTextToSpeech, newDirectCallMeter } = await import('../src/direct-call-runtime.js');
    let clock = 0;
    const f = feed();
    const tts = cloudTextToSpeech({
      post: (async () => ({})) as never,
      chatId: 'c1',
      engine: 'openai',
      model: 'tts-1',
      voice: 'alloy',
      sound: {},
      meter: newDirectCallMeter(),
      stream: { post: f.post, player: player().stream },
    });
    const lines: string[] = [];
    const call = startDirectCall(
      { ...harness().engines, tts },
      {
        sendTurn: async () => {},
        now: () => clock,
        onTiming: (l) => lines.push(l),
      },
      () => {},
    );
    call.agentText(1, 'The build is green and every check has passed.', true);
    clock = 300;
    f.push(chunk(1));
    await flush();
    await flush();
    clock = 1200;
    f.push(chunk(2), { done: true, costUsd: null });
    await flush();
    await flush();
    expect(lines).toContain('speak 300ms to first audio for 46 characters');
    expect(lines).toContain('speak 1200ms to all audio');
    call.end();
  });

  it('reads newline-delimited JSON split anywhere across network reads', async () => {
    const { ndjsonLines } = await import('../src/direct-call-runtime.js');
    const enc = new TextEncoder();
    const parts = ['{"a":1}\n{"b"', ':2}\n', '{"c":3}'].map((s) => enc.encode(s));
    const body = (async function* () {
      yield* parts;
    })();
    const out: unknown[] = [];
    for await (const l of ndjsonLines(body)) out.push(l);
    expect(out).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });
});
