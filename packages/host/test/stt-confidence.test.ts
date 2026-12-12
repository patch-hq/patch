import { describe, test, expect } from 'vitest';
import pino from 'pino';
import { readFileSync } from 'node:fs';
import { speechOf } from '../src/audio/stt-confidence.js';
import { GroqWhisperBackend } from '../src/audio/whisper.js';

const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures/groq-verbose-json.json', import.meta.url), 'utf8'),
);

const DEFAULTS = { noSpeech: 0.6, logprob: -1 };
const seg = (text: string, no_speech_prob: number, avg_logprob = -0.3) => ({
  text,
  no_speech_prob,
  avg_logprob,
});
const SPEECH = ['book', 'quiet', 'noisy', 'okgo', 'hangon', 'yes', 'thanks', 'um'] as const;
const MODELS = ['whisper-large-v3', 'whisper-large-v3-turbo'] as const;

describe('speechOf', () => {
  test('a segment above the no-speech threshold is dropped, one at it is kept', () => {
    const reply = { text: ' a b', segments: [seg(' a', 0.6), seg(' b', 0.61)] };
    const read = speechOf('x', reply, DEFAULTS);
    expect(read.text).toBe('a');
    expect(read.rejected).toEqual([
      { text: 'b', noSpeechProb: 0.61, avgLogprob: -0.3, reason: 'no_speech' },
    ]);
  });
  test('a segment below the word-confidence threshold is dropped, one at it is kept', () => {
    const reply = { text: ' a b', segments: [seg(' a', 0, -1), seg(' b', 0, -1.01)] };
    const read = speechOf('x', reply, DEFAULTS);
    expect(read.text).toBe('a');
    expect(read.rejected).toEqual([
      { text: 'b', noSpeechProb: 0, avgLogprob: -1.01, reason: 'low_confidence' },
    ]);
  });
  test('every segment, kept or dropped, comes back with its scores for the log', () => {
    const reply = { text: ' a b', segments: [seg(' a', 0.1, -0.3), seg(' b', 0.9, -0.2)] };
    expect(speechOf('x', reply, DEFAULTS).scored).toEqual([
      { text: 'a', noSpeechProb: 0.1, avgLogprob: -0.3 },
      { text: 'b', noSpeechProb: 0.9, avgLogprob: -0.2 },
    ]);
  });
  test('both thresholds are the caller’s', () => {
    const reply = { text: ' a', segments: [seg(' a', 0.4, -0.7)] };
    expect(speechOf('x', reply, { noSpeech: 0.3, logprob: -1 }).text).toBe('');
    expect(speechOf('x', reply, { noSpeech: 0.5, logprob: -0.6 }).text).toBe('');
    expect(speechOf('x', reply, { noSpeech: 0.5, logprob: -0.8 }).text).toBe('a');
  });
  test('what the model says is never judged by its words', () => {
    const said = { text: ' Thank you.', segments: [seg(' Thank you.', 0.01, -0.2)] };
    expect(speechOf('x', said, DEFAULTS).text).toBe('Thank you.');
  });
  test('an answer without either score is an error, not a pass', () => {
    expect(() => speechOf('x', { text: 'hi' }, DEFAULTS)).toThrow(/no segments with/);
    for (const s of [
      { text: 'hi', avg_logprob: -0.2 },
      { text: 'hi', no_speech_prob: 0.1 },
    ]) {
      expect(() => speechOf('x', { text: 'hi', segments: [s] }, DEFAULTS)).toThrow(
        /no_speech_prob and avg_logprob/,
      );
    }
  });
  test('an empty transcript is empty', () => {
    expect(speechOf('x', { text: '  ' }, DEFAULTS)).toEqual({ text: '', rejected: [], scored: [] });
  });
});

describe('speechOf on recorded Groq answers, at the defaults', () => {
  test('every spoken clip passes on both models, short words and quiet or noisy speech too', () => {
    for (const m of MODELS) {
      for (const clip of SPEECH) {
        const read = speechOf('x', fixtures[m][clip], DEFAULTS);
        expect(read.rejected, `${m} ${clip}`).toEqual([]);
        expect(read.text).toBe(fixtures[m][clip].text.trim());
      }
    }
  });
  test('breath the models wrote as "you" is dropped on both, by word confidence', () => {
    for (const m of MODELS) {
      const read = speechOf('x', fixtures[m].breath, DEFAULTS);
      expect(read.text, m).toBe('');
      expect(read.rejected[0]!.text).toBe('you');
    }
    // turbo scores no_speech_prob 0: only the word confidence catches it there.
    expect(
      speechOf('x', fixtures['whisper-large-v3-turbo'].breath, DEFAULTS).rejected[0]!.reason,
    ).toBe('low_confidence');
  });
  test('keyboard clicks written as "Thank you." are dropped by large-v3’s no-speech score', () => {
    const read = speechOf('x', fixtures['whisper-large-v3'].keys, DEFAULTS);
    expect(read.text).toBe('');
    expect(read.rejected[0]!.reason).toBe('no_speech');
  });
  test('turbo’s "Thank you." from clicks scores like a real "Yes.": no cut-off tells them apart', () => {
    const turbo = fixtures['whisper-large-v3-turbo'];
    const clicks = turbo.keys.segments[0].avg_logprob;
    const yes = turbo.yes.segments[0].avg_logprob;
    expect(turbo.keys.segments[0].no_speech_prob).toBe(0);
    expect(Math.abs(clicks - yes)).toBeLessThan(0.05);
    expect(speechOf('x', turbo.keys, DEFAULTS).text).toBe('Thank you.');
  });
  test('silence and steady noise come back as "." or "..." and are not dropped', () => {
    for (const m of MODELS) {
      for (const clip of ['silence', 'pink', 'room'] as const) {
        expect(speechOf('x', fixtures[m][clip], DEFAULTS).text, `${m} ${clip}`).toBe('.');
      }
    }
  });
});

describe('GroqWhisperBackend confidence filter', () => {
  function backend(reply: unknown, warnings: string[], threshold?: number, logprob?: number) {
    const logger = pino({ level: 'silent' });
    logger.warn = ((_o: unknown, m: string) => warnings.push(m)) as unknown as typeof logger.warn;
    const bodies: FormData[] = [];
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'k',
      ...(threshold !== undefined ? { noSpeechThreshold: () => threshold } : {}),
      ...(logprob !== undefined ? { logprobThreshold: () => logprob } : {}),
      fetchImpl: (async (_u: string, init: RequestInit) => {
        bodies.push(init.body as FormData);
        return new Response(JSON.stringify(reply), { status: 200 });
      }) as typeof fetch,
    });
    return { w, bodies };
  }
  const pcm = new Int16Array(16000).fill(3000);

  test('asks for verbose_json and drops a segment the model scores as not speech, logging it', async () => {
    const warnings: string[] = [];
    const { w, bodies } = backend(fixtures['whisper-large-v3'].keys, warnings);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('');
    expect(bodies[0]!.get('response_format')).toBe('verbose_json');
    expect(warnings).toEqual([
      'groq whisper: segment dropped, the model does not believe it is speech',
    ]);
  });

  test('speech said clearly gets through', async () => {
    const { w } = backend(fixtures['whisper-large-v3'].thanks, []);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('Thanks.');
  });

  test('only the believed segments of a mixed reply are kept', async () => {
    const { w } = backend(fixtures.constructed.mixed, []);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('open the garage.');
  });

  test('the account’s thresholds are read per request', async () => {
    // brown noise: large-v3 scored no_speech_prob 0.25.
    expect(
      await backend(fixtures['whisper-large-v3'].brown, [], 0.2).w.transcribe(pcm, {
        priority: 'final',
      }),
    ).toBe('');
    // "Yes." scored avg_logprob -0.74 on large-v3: kept at -1, dropped at -0.6.
    const yes = fixtures['whisper-large-v3'].yes;
    expect(await backend(yes, [], undefined, -0.6).w.transcribe(pcm, { priority: 'final' })).toBe(
      '',
    );
    expect(await backend(yes, []).w.transcribe(pcm, { priority: 'final' })).toBe('Yes.');
  });

  test('a clip (dictation, voice note) is filtered the same way', async () => {
    const { w, bodies } = backend(fixtures['whisper-large-v3'].keys, []);
    expect(await w.transcribeClip(Buffer.from('x'), 'wav')).toBe('');
    expect(bodies[0]!.get('response_format')).toBe('verbose_json');
  });

  test('a reply with text but no segments is an error, not a pass', async () => {
    const { w } = backend({ text: 'hello' }, []);
    await expect(w.transcribe(pcm, { priority: 'final' })).rejects.toThrow(/no segments with/);
  });
});
