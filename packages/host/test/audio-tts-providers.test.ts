// OpenAI and Gemini text to speech behind the shared TtsBackend interface:
// the request each makes, the PCM it hands on, the voices it lists, and a
// refusal in the provider's own words (an out-of-credits one as a limit).

import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { createOpenAiTts, OPENAI_TTS_MODEL } from '../src/audio/openai-tts.js';
import { createGeminiTts, GEMINI_TTS_MODEL } from '../src/audio/gemini-tts.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import type { SpeechUsage } from '../src/audio/voiceCost.js';
import type { TtsChunk } from '../src/audio/tts.js';

const logger = pino({ level: 'silent' });
const KEY = 'k'.repeat(20);

const bodyOf = (parts: Uint8Array[], status = 200): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const p of parts) c.enqueue(p);
        c.close();
      },
    }),
    { status },
  );

async function drain(it: AsyncIterableIterator<TtsChunk>): Promise<TtsChunk[]> {
  const out: TtsChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe('OpenAiTtsBackend', () => {
  test('asks for gpt-4o-mini-tts as raw PCM and hands on whole samples, bill by audio length', async () => {
    // 3 bytes then 3 bytes: the odd byte at the first boundary joins the next chunk.
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(bodyOf([new Uint8Array([1, 0, 2]), new Uint8Array([0, 3, 0])]));
    const usage: SpeechUsage[] = [];
    const b = createOpenAiTts({
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 9,
    });
    const s = await b.synthesize('Hello', 'coral');
    const chunks = await drain(s.iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/audio/speech');
    expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body)).toEqual({
      model: OPENAI_TTS_MODEL,
      voice: 'coral',
      input: 'Hello',
      response_format: 'pcm',
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([1, 2, 3]);
    expect(chunks[0]!.first).toBe(true);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ provider: 'openai', model: OPENAI_TTS_MODEL, characters: 5 });
    expect(usage[0]!.audioSeconds).toBeCloseTo(6 / 48_000, 8);
    expect(usage[0]!.usd).toBeCloseTo((6 / 48_000 / 60) * 0.015, 12);
  });

  test('no key, or no voice, throws and asks for neither fetch', async () => {
    const fetchImpl = vi.fn();
    const noKey = createOpenAiTts({ apiKey: undefined, logger, fetchImpl });
    expect(noKey.isReady()).toBe(false);
    await expect(noKey.synthesize('x', 'coral')).rejects.toThrow(/no OpenAI key/);
    const noVoice = createOpenAiTts({ apiKey: KEY, logger, fetchImpl });
    await expect(noVoice.synthesize('x')).rejects.toThrow(/no voice is chosen/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('out of credits is a provider limit, not a plain refusal', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { message: 'You exceeded your current quota', code: 'insufficient_quota' },
        }),
        { status: 429 },
      ),
    );
    const b = createOpenAiTts({ apiKey: KEY, logger, fetchImpl });
    const err = await b.synthesize('x', 'coral').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as ProviderLimitError).message).toMatch(/OpenAI is out of credits/);
  });

  test('any other refusal carries the provider’s words', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'bad voice' } }), { status: 400 }),
      );
    const b = createOpenAiTts({ apiKey: KEY, logger, fetchImpl });
    await expect(b.synthesize('x', 'nope')).rejects.toThrow(
      /OpenAI refused speech: HTTP 400: bad voice/,
    );
  });

  test('an empty stream is a failure, never a quiet success', async () => {
    const b = createOpenAiTts({
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(bodyOf([])),
    });
    const s = await b.synthesize('x', 'coral');
    await expect(drain(s.iterator)).rejects.toThrow(/empty audio stream/);
  });

  test('lists the voices its documentation names', async () => {
    const b = createOpenAiTts({ apiKey: KEY, logger });
    const voices = await b.listVoices();
    expect(voices.map((v) => v.id)).toContain('coral');
  });
});

describe('GeminiTtsBackend', () => {
  const sse = (...events: unknown[]): Response =>
    bodyOf([
      new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')),
    ]);
  const b64 = (bytes: number[]): string => Buffer.from(bytes).toString('base64');

  test('streams the interaction and hands on the audio deltas as PCM', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        sse(
          { event_type: 'interaction.start' },
          { event_type: 'step.delta', delta: { type: 'audio', data: b64([1, 0, 2, 0]) } },
          { event_type: 'step.delta', delta: { type: 'audio', data: b64([3, 0]) } },
          { event_type: 'interaction.complete' },
        ),
      );
    const usage: SpeechUsage[] = [];
    const b = createGeminiTts({
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 4,
    });
    const s = await b.synthesize('Hello', 'Kore');
    const chunks = await drain(s.iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    expect(JSON.parse(init.body)).toMatchObject({
      model: GEMINI_TTS_MODEL,
      stream: true,
      response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([1, 2, 3]);
    expect(usage[0]).toMatchObject({ provider: 'gemini', model: GEMINI_TTS_MODEL, at: 4 });
  });

  test('an error event mid-stream fails the synthesis with Gemini’s words', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        sse(
          { event_type: 'step.delta', delta: { type: 'audio', data: b64([1, 0]) } },
          { error: { status: 'INTERNAL', message: 'boom' } },
        ),
      );
    const b = createGeminiTts({ apiKey: KEY, logger, fetchImpl });
    const s = await b.synthesize('x', 'Kore');
    await expect(drain(s.iterator)).rejects.toThrow(/Gemini stream failed: INTERNAL boom/);
  });

  test('RESOURCE_EXHAUSTED is a provider limit', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
          { status: 429 },
        ),
      );
    const b = createGeminiTts({ apiKey: KEY, logger, fetchImpl });
    const err = await b.synthesize('x', 'Kore').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as ProviderLimitError).message).toMatch(/Gemini is out of credits/);
  });

  test('no key, or no voice, throws', async () => {
    await expect(createGeminiTts({ apiKey: '', logger }).synthesize('x', 'Kore')).rejects.toThrow(
      /no Gemini key/,
    );
    await expect(createGeminiTts({ apiKey: KEY, logger }).synthesize('x')).rejects.toThrow(
      /no voice is chosen/,
    );
  });

  test('lists the prebuilt voices its documentation names', async () => {
    const voices = await createGeminiTts({ apiKey: KEY, logger }).listVoices();
    expect(voices.map((v) => v.id)).toContain('Kore');
  });
});
