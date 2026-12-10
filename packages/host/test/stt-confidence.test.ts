import { describe, test, expect } from 'vitest';
import pino from 'pino';
import { segmentRejection } from '../src/audio/stt-confidence.js';
import { hasSpeechEnergy } from '../src/audio/speech-energy.js';
import { GroqWhisperBackend } from '../src/audio/whisper.js';

const seg = (text: string, no_speech_prob: number, avg_logprob: number) => ({
  text,
  no_speech_prob,
  avg_logprob,
});

describe('segmentRejection', () => {
  test('"Thank you." on silence (model unsure) is rejected', () => {
    expect(segmentRejection(seg(' Thank you.', 0.55, -0.9))).toMatch(/stock phrase/);
  });
  test('a clear, confident "Thank you." from the user passes', () => {
    expect(segmentRejection(seg(' Thank you.', 0.02, -0.15))).toBeUndefined();
  });
  test('any text the model itself marks as not speech is rejected', () => {
    expect(segmentRejection(seg(' book the car in', 0.9, -1.4))).toMatch(/low confidence/);
  });
  test('a long sentence with middling confidence passes: one signal alone is not enough', () => {
    expect(segmentRejection(seg(' book the car in', 0.7, -0.5))).toBeUndefined();
    expect(segmentRejection(seg(' book the car in', 0.1, -1.5))).toBeUndefined();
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

describe('GroqWhisperBackend confidence filter', () => {
  function backend(reply: unknown, warnings: string[]) {
    const logger = pino({ level: 'silent' });
    logger.warn = ((_o: unknown, m: string) => warnings.push(m)) as unknown as typeof logger.warn;
    return new GroqWhisperBackend({
      backend: 'groq',
      logger,
      groqApiKey: 'k',
      fetchImpl: (async () => new Response(JSON.stringify(reply), { status: 200 })) as typeof fetch,
    });
  }
  const pcm = new Int16Array(16000).fill(3000);

  test('a hallucinated "Thank you. Thank you." comes back empty and is logged', async () => {
    const warnings: string[] = [];
    const w = backend(
      {
        text: ' Thank you. Thank you.',
        segments: [seg(' Thank you.', 0.5, -0.95), seg(' Thank you.', 0.6, -1.1)],
      },
      warnings,
    );
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('');
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/rejected as not speech/);
  });

  test('a real "Thank you." said clearly gets through', async () => {
    const w = backend({ text: ' Thank you.', segments: [seg(' Thank you.', 0.01, -0.12)] }, []);
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('Thank you.');
  });

  test('only the believed segments of a mixed reply are kept', async () => {
    const w = backend(
      {
        text: ' open the garage. Thank you.',
        segments: [seg(' open the garage.', 0.02, -0.2), seg(' Thank you.', 0.7, -1.3)],
      },
      [],
    );
    expect(await w.transcribe(pcm, { priority: 'final' })).toBe('open the garage.');
  });

  test('a reply with text but no segments is an error, not a pass', async () => {
    const w = backend({ text: 'hello' }, []);
    await expect(w.transcribe(pcm, { priority: 'final' })).rejects.toThrow(/missing .segments/);
  });
});
