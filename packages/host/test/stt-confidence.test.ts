import { describe, test, expect } from 'vitest';
import pino from 'pino';
import { readFileSync } from 'node:fs';
import { speechOf } from '../src/audio/stt-confidence.js';
import { hasSpeechEnergy } from '../src/audio/speech-energy.js';
import { GroqWhisperBackend } from '../src/audio/whisper.js';

const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures/groq-verbose-json.json', import.meta.url), 'utf8'),
);

describe('speechOf', () => {
  test('a segment above the threshold is dropped, one at or below it is kept', () => {
    const reply = {
      text: ' a b',
      segments: [
        { text: ' a', no_speech_prob: 0.6 },
        { text: ' b', no_speech_prob: 0.61 },
      ],
    };
    const read = speechOf('x', reply, 0.6);
    expect(read.text).toBe('a');
    expect(read.rejected).toEqual([{ text: 'b', noSpeechProb: 0.61 }]);
  });
  test('the threshold is the caller’s', () => {
    const reply = { text: ' a', segments: [{ text: ' a', no_speech_prob: 0.4 }] };
    expect(speechOf('x', reply, 0.3).text).toBe('');
    expect(speechOf('x', reply, 0.5).text).toBe('a');
  });
  test('what the model says is never judged by its words', () => {
    const f = fixtures.constructed.silenceThankYou;
    expect(speechOf('x', f, 0.6).text).toBe('');
    const said = { text: ' Thank you.', segments: [{ text: ' Thank you.', no_speech_prob: 0.01 }] };
    expect(speechOf('x', said, 0.6).text).toBe('Thank you.');
  });
  test('an answer without no_speech_prob is an error, not a pass', () => {
    expect(() => speechOf('x', { text: 'hi' }, 0.6)).toThrow(/no segments with no_speech_prob/);
    expect(() => speechOf('x', { text: 'hi', segments: [{ text: 'hi' }] }, 0.6)).toThrow(
      /no_speech_prob/,
    );
  });
  test('an empty transcript is empty', () => {
    expect(speechOf('x', { text: '  ' }, 0.6)).toEqual({ text: '', rejected: [] });
  });
  test('recorded Groq answers: speech passes at the default, whatever the model', () => {
    for (const m of ['whisper-large-v3', 'whisper-large-v3-turbo'] as const) {
      expect(speechOf('x', fixtures[m].sentence, 0.6).text).toBe(
        'Please book the car in for Tuesday morning.',
      );
    }
    expect(speechOf('x', fixtures['whisper-large-v3'].thankYou, 0.6).text).toBe('Thank you.');
  });
  test('recorded Groq answers: silence and noise are only dropped where the model scores them', () => {
    const v3 = fixtures['whisper-large-v3'];
    // large-v3 scored silence 0.18 and noise 0.17–0.33: below the default, so kept as ".".
    expect(speechOf('x', v3.silence, 0.6).text).toBe('.');
    expect(speechOf('x', v3.hum, 0.6).text).toBe('.');
    // Lowered to 0.3, the model's own 0.33 for the hum is dropped; 0.18 silence still is not.
    expect(speechOf('x', v3.hum, 0.3).text).toBe('');
    expect(speechOf('x', v3.silence, 0.3).text).toBe('.');
    // turbo reports 0 for everything: nothing is ever dropped.
    expect(speechOf('x', fixtures['whisper-large-v3-turbo'].hum, 0.1).text).toBe('Okay.');
  });
});

describe('hasSpeechEnergy', () => {
  test('silence and room tone are not speech', () => {
    expect(hasSpeechEnergy(new Int16Array(16000)).ok).toBe(false);
    expect(hasSpeechEnergy(new Int16Array(16000).fill(40)).ok).toBe(false);
  });
  test('a click is too short to be speech', () => {
    const pcm = new Int16Array(16000);
    pcm.fill(8000, 0, 480 * 2);
    expect(hasSpeechEnergy(pcm).ok).toBe(false);
  });
  test('a quarter second of speech-level audio is speech', () => {
    expect(hasSpeechEnergy(new Int16Array(4000).fill(3000)).ok).toBe(true);
  });
});

describe('GroqWhisperBackend no-speech filter', () => {
  function backend(reply: unknown, warnings: string[], threshold?: number) {
    const logger = pino({ level: 'silent' });
    logger.warn = ((_o: unknown, m: string) => warnings.push(m)) as unknown as typeof logger.warn;
    const bodies: FormData[] = [];
    const w = new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'k',
      ...(threshold !== undefined ? { noSpeechThreshold: () => threshold } : {}),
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
    const { w, bodies } = backend(fixtures.constructed.silenceThankYou, warnings);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('');
    expect(bodies[0]!.get('response_format')).toBe('verbose_json');
    expect(warnings).toEqual(['groq whisper: segment dropped, the model says it is not speech']);
  });

  test('speech said clearly gets through', async () => {
    const { w } = backend(fixtures['whisper-large-v3'].thankYou, []);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('Thank you.');
  });

  test('only the believed segments of a mixed reply are kept', async () => {
    const { w } = backend(fixtures.constructed.mixed, []);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('open the garage.');
  });

  test('the account’s threshold is read per request', async () => {
    const { w } = backend(fixtures['whisper-large-v3'].hum, [], 0.3);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('');
  });

  test('a clip (dictation, voice note) is filtered the same way', async () => {
    const { w, bodies } = backend(fixtures.constructed.silenceThankYou, []);
    expect(await w.transcribeClip(Buffer.from('x'), 'wav')).toBe('');
    expect(bodies[0]!.get('response_format')).toBe('verbose_json');
  });

  test('a reply with text but no segments is an error, not a pass', async () => {
    const { w } = backend({ text: 'hello' }, []);
    await expect(w.transcribe(pcm, { priority: 'final' })).rejects.toThrow(
      /no no_speech_prob|no segments/,
    );
  });
});
