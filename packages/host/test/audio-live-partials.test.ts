// The live transcript: the host re-transcribes the growing utterance prefix
// and paints the result into the surface's composer while the user is still
// speaking. For that to be worth having rather than a fake, the FINAL is never
// sacrificed to it. (Whisper's stock answers to
// near-silence are dropped by the model's own no_speech_prob, not here.)

import { describe, test, expect, vi } from 'vitest';

/** A mic frame of steady loud audio. */
const speechFrame = (samples = 3840): Int16Array => new Int16Array(samples).fill(3000);
import pino from 'pino';
import type { Vad, VadFrameResult } from '../src/audio/vad.js';
import {
  createWhisper,
  PartialBudgetExhaustedError,
  type WhisperBackend,
} from '../src/audio/whisper.js';
import type { TtsSpeaker, TtsSynthesis } from '../src/audio/tts.js';
import { VoiceSession, type SessionDeps } from '../src/audio/session.js';
import type { AudioEvent } from '@patch/wire/audio';

const logger = pino({ level: 'silent' });

describe('which backends offer a live transcript', () => {
  test('Groq does — a fresh request per prefix, paid for out of a reserved slice of its quota', () => {
    expect(createWhisper({ backend: 'groq', logger, groqApiKey: 'k' }).supportsLivePartials).toBe(
      true,
    );
  });

  test('a model on this host does — one pass in flight at a time, so the final waits behind at most one', () => {
    expect(
      createWhisper({ backend: 'local', logger, localSidecarUrl: 'ws://127.0.0.1:1' })
        .supportsLivePartials,
    ).toBe(true);
  });

  test('an unconfigured host has nothing to ask, and the mock has nothing worth showing', () => {
    expect(createWhisper({ backend: 'off', logger }).supportsLivePartials).toBe(false);
    expect(createWhisper({ backend: 'mock', logger }).supportsLivePartials).toBe(false);
  });
});

class OneUtteranceVad implements Vad {
  private first = true;
  async feed(): Promise<VadFrameResult> {
    if (this.first) {
      this.first = false;
      return { prob: 0.9, event: 'utterance_start', state: 'speech' };
    }
    return { prob: 0.9, event: null, state: 'speech' };
  }
  reset(): void {}
  async close(): Promise<void> {}
}

/** VAD that opens an utterance and closes it on the Nth frame. */
class ScriptedVad implements Vad {
  private i = 0;
  constructor(private readonly script: VadFrameResult['event'][]) {}
  async feed(): Promise<VadFrameResult> {
    const event = this.script[this.i++] ?? null;
    return {
      prob: 0.9,
      event,
      state: event === 'utterance_end' ? 'silence' : 'speech',
    };
  }
  reset(): void {}
  async close(): Promise<void> {}
}

const kokoro: TtsSpeaker = {
  isReady: () => true,
  async close() {},
  async synthesize(): Promise<TtsSynthesis> {
    async function* gen(): AsyncGenerator<{ pcm: Int16Array; first: boolean }> {
      yield { pcm: new Int16Array(240), first: true };
    }
    return { iterator: gen(), async cancel() {} };
  },
};

function backendReturning(
  transcribe: (pcm: Int16Array, opts?: { priority?: 'final' | 'partial' }) => Promise<string>,
  supportsLivePartials = true,
): WhisperBackend {
  return {
    supportsLivePartials,
    transcribe,
    async transcribeClip() {
      return '';
    },
    async close() {},
  };
}

function makeSession(args: {
  whisper: WhisperBackend;
  vad: Vad;
  audio: AudioEvent[];
  onSubmit?: (message: string) => void;
  /** A note only commits on the gesture; a call commits on VAD silence. */
  role?: 'voice-note' | 'voice-call';
}): VoiceSession {
  const deps: SessionDeps = {
    vad: args.vad,
    whisper: args.whisper,
    tts: kokoro,
    logger,
    sendAudio: (ev) => args.audio.push(ev),
    sendBinary: () => {},
    submitUserTurn: async ({ message }: { message: string }) => {
      args.onSubmit?.(message);
      return 'ok';
    },
  };
  return new VoiceSession(
    {
      sessionId: 'sess-live',
      accountId: 'acct1',
      surfaceId: 'surf1',
      surfaceKind: 'web',
      chatId: 'chat1',
      role: args.role ?? 'voice-note',
    },
    deps,
  );
}

/** 0.5s @ 16 kHz — the minimum prefix the session will transcribe. */
const HALF_SECOND = 8000;
/** 1s @ 16 kHz — the minimum NEW audio between two passes. */
const ONE_SECOND = 16000;

function partials(audio: AudioEvent[]): string[] {
  return audio
    .filter((e) => e.type === 'audio.transcript_partial')
    .map((e) => (e as { text: string }).text);
}

/** Let the fire-and-forget partial settle. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20));
}

describe('the live transcript paints as the user speaks', () => {
  test('a call on a backend that offers partials gets them; the text grows with the utterance', async () => {
    const audio: AudioEvent[] = [];
    let call = 0;
    const session = makeSession({
      whisper: backendReturning(async () => {
        call += 1;
        return call === 1 ? 'add milk' : 'add milk to the shopping list';
      }),
      vad: new OneUtteranceVad(),
      audio,
      role: 'voice-call',
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    expect(partials(audio)).toEqual(['add milk', 'add milk to the shopping list']);
  });

  test('a backend that does not offer them is never asked', async () => {
    const audio: AudioEvent[] = [];
    const transcribe = vi.fn(async () => 'never shown');
    const session = makeSession({
      whisper: backendReturning(transcribe, false),
      vad: new OneUtteranceVad(),
      audio,
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    expect(partials(audio)).toEqual([]);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe('the final is never altered by the live transcript', () => {
  test('a note that really is "Thank you." still becomes the turn', async () => {
    const audio: AudioEvent[] = [];
    const submitted: string[] = [];
    const session = makeSession({
      whisper: backendReturning(async () => 'Thank you.'),
      vad: new ScriptedVad(['utterance_start', 'utterance_end']),
      audio,
      onSubmit: (m) => submitted.push(m),
      role: 'voice-call',
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await session.waitForSpeakDone();
    expect(audio.some((e) => e.type === 'audio.transcript_final')).toBe(true);
    expect(submitted).toEqual(['Thank you.']);
  });
});

describe('the final is protected from the live transcript', () => {
  test('an exhausted partial budget skips one pass, retries, and leaves the turn untouched', async () => {
    const audio: AudioEvent[] = [];
    const submitted: string[] = [];
    let partialCalls = 0;
    const session = makeSession({
      whisper: backendReturning(async (_pcm, opts) => {
        if (opts?.priority === 'partial') {
          partialCalls++;
          // The rolling minute is full for the first pass only.
          if (partialCalls === 1) {
            throw new PartialBudgetExhaustedError('partial skipped: 12/20 used this minute');
          }
          return 'what I';
        }
        return 'what I actually said';
      }),
      vad: new ScriptedVad(['utterance_start', null, null, 'utterance_end']),
      audio,
      onSubmit: (m) => submitted.push(m),
      role: 'voice-call',
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await session.waitForSpeakDone();

    // The refusal is not a session error — nothing is reported to the surface.
    expect(audio.some((e) => e.type === 'audio.error')).toBe(false);
    // The live words carry on once a slot frees, rather than freezing for
    // the rest of the utterance.
    expect(partialCalls).toBeGreaterThan(1);
    expect(partials(audio)).toEqual(['what I']);
    expect(submitted).toEqual(['what I actually said']);
  });

  test('a partial that errors for any other reason also stops, and the final still runs', async () => {
    const audio: AudioEvent[] = [];
    const submitted: string[] = [];
    const session = makeSession({
      whisper: backendReturning(async (_pcm, opts) => {
        if (opts?.priority === 'partial') throw new Error('groq whisper 500: upstream');
        return 'the turn survives';
      }),
      vad: new ScriptedVad(['utterance_start', null, null, 'utterance_end']),
      audio,
      onSubmit: (m) => submitted.push(m),
      role: 'voice-call',
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await session.waitForSpeakDone();
    expect(partials(audio)).toEqual([]);
    expect(submitted).toEqual(['the turn survives']);
  });
});

/**
 * Audio that says words: each 100 ms of a word is filled with its code, and
 * silence is zeros. `hearing` is a backend that "transcribes" exactly the words
 * whose audio it was given, so a test can check that nothing said is left out.
 */
const WORD_SAMPLES = 1600;
const WORDS = ['add', 'oat', 'milk', 'and', 'bread', 'then', 'eggs', 'please', 'thanks'];
function word(w: string, tenths = 3): Int16Array {
  const code = 1000 + WORDS.indexOf(w);
  if (code < 1000) throw new Error(`unknown word ${w}`);
  return new Int16Array(WORD_SAMPLES * tenths).fill(code);
}
function quiet(tenths: number): Int16Array {
  return new Int16Array(WORD_SAMPLES * tenths);
}
function heard(pcm: Int16Array): string {
  const out: string[] = [];
  let last = 0;
  for (let i = 0; i < pcm.length; i += 160) {
    const v = pcm[i]!;
    if (v >= 1000 && v !== last) out.push(WORDS[v - 1000]!);
    last = v;
  }
  return out.join(' ');
}
function hearing(
  refuse: (call: number, opts?: { priority?: 'final' | 'partial' }) => boolean = () => false,
): WhisperBackend & { calls: number } {
  const b = {
    calls: 0,
    supportsLivePartials: true,
    async transcribe(pcm: Int16Array, opts?: { priority?: 'final' | 'partial' }) {
      b.calls += 1;
      if (refuse(b.calls, opts)) throw new PartialBudgetExhaustedError('partial skipped');
      return heard(pcm);
    },
    async transcribeClip() {
      return '';
    },
    async close() {},
  };
  return b;
}

/** A VAD driven by the test: `start()`/`end()` arm the event for the next frame. */
class HandVad implements Vad {
  private event: VadFrameResult['event'] = null;
  start(): void {
    this.event = 'utterance_start';
  }
  end(): void {
    this.event = 'utterance_end';
  }
  async feed(): Promise<VadFrameResult> {
    const event = this.event;
    this.event = null;
    return { prob: 0.9, event, state: event === 'utterance_end' ? 'silence' : 'speech' };
  }
  reset(): void {}
  async close(): Promise<void> {}
}

/** Feed `pcm` as 100 ms frames, letting reads land between them. */
async function speak(session: VoiceSession, pcm: Int16Array): Promise<void> {
  for (let i = 0; i < pcm.length; i += WORD_SAMPLES) {
    await session.onMicFrame(pcm.subarray(i, i + WORD_SAMPLES));
    await new Promise((r) => setImmediate(r));
  }
}

/** The speaker stops for `tenths` of a second: the VAD calls it over half a second in, as Silero does. */
async function pause(session: VoiceSession, vad: HandVad, tenths: number): Promise<void> {
  await speak(session, quiet(5));
  vad.end();
  await speak(session, quiet(Math.max(1, tenths - 5)));
}

describe('a dictated note is only live on a backend that streams', () => {
  test('a clip reader (Groq, Whisper) shows nothing while the user talks and is never asked for a partial', async () => {
    const audio: AudioEvent[] = [];
    const vad = new HandVad();
    const whisper = hearing();
    const asked: Array<'final' | 'partial' | undefined> = [];
    const spy: WhisperBackend = {
      ...whisper,
      transcribe: async (pcm, opts) => {
        asked.push(opts?.priority);
        return whisper.transcribe(pcm, opts);
      },
    };
    const session = makeSession({ whisper: spy, vad, audio });
    session.onSessionStart();
    vad.start();
    for (const w of ['add', 'oat', 'milk']) await speak(session, word(w));
    await pause(session, vad, 10);
    vad.start();
    for (const w of ['and', 'bread']) await speak(session, word(w));
    await pause(session, vad, 10);
    expect(partials(audio)).toEqual([]);
    expect(asked).not.toContain('partial');
  });

  test('a streaming backend: its words build up phrase by phrase, including words that land just after a pause', async () => {
    const audio: AudioEvent[] = [];
    const vad = new HandVad();
    let emit: (t: string) => void = () => {};
    const whisper = {
      supportsLivePartials: false,
      transcribe: vi.fn(async () => ''),
      transcribeClip: async () => '',
      close: async () => {},
      openLiveStream: (onText: (t: string) => void) => {
        emit = onText;
        return { push: () => {}, close: () => {}, audioSeconds: 0 };
      },
    } as unknown as WhisperBackend;
    const session = makeSession({ whisper, vad, audio });
    session.onSessionStart();
    vad.start();
    await speak(session, word('add'));
    emit('add');
    await speak(session, word('milk'));
    await pause(session, vad, 6);
    emit('add milk');
    vad.start();
    await speak(session, word('and'));
    emit('and');
    await speak(session, word('bread'));
    emit('and bread');
    expect(partials(audio)).toEqual(['add', 'add milk', 'add milk and', 'add milk and bread']);
    expect(whisper.transcribe).not.toHaveBeenCalled();
  });

  test('a call still shows only the utterance in progress — each one is its own turn', async () => {
    const TWO_PHRASES: VadFrameResult['event'][] = [
      'utterance_start',
      'utterance_end',
      'utterance_start',
    ];
    const audio: AudioEvent[] = [];
    const answers = ['first', 'first final', 'second'];
    let i = 0;
    const session = makeSession({
      whisper: backendReturning(async () => answers[i++] ?? ''),
      vad: new ScriptedVad(TWO_PHRASES),
      audio,
      role: 'voice-call',
    });
    session.onSessionStart();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    await session.onMicFrame(speechFrame(ONE_SECOND));
    await session.waitForSpeakDone();
    await session.onMicFrame(speechFrame(HALF_SECOND));
    await settle();
    expect(partials(audio)).toEqual(['first', 'second']);
  });
});
