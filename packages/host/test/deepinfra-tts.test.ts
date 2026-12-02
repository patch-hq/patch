// Kokoro on DeepInfra (deepinfra-tts.ts): one streamed request per piece of text,
// a reply spoken sentence by sentence through the shared pipeline, and the
// voices from a recorded copy of DeepInfra's description of the model.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, test, vi } from 'vitest';
import { createDeepInfraTts, DEEPINFRA_KOKORO_MODEL } from '../src/audio/deepinfra-tts.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import type { TtsChunk } from '../src/audio/tts.js';
import type { SpeechUsage } from '../src/audio/voiceCost.js';

const logger = pino({ level: 'silent' });
const KEY = 'di-test-key-0123456789';
const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

function pcmBytes(n: number, value: number): Uint8Array {
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(value, i * 2);
  return new Uint8Array(b);
}

/** A response whose body arrives in two network chunks, the first ending mid-sample. */
function streamed(bytes: Uint8Array): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.subarray(0, 101));
        c.enqueue(bytes.subarray(101));
        c.close();
      },
    }),
  );
}

async function drain(audio: AsyncIterableIterator<TtsChunk>): Promise<TtsChunk[]> {
  const out: TtsChunk[] = [];
  for await (const c of audio) out.push(c);
  return out;
}

describe('Kokoro on DeepInfra', () => {
  test('one synthesis is one streamed request for raw PCM in the chosen voice, billed by character', async () => {
    const fetchImpl = vi.fn(async () => streamed(pcmBytes(300, 5)));
    const usage: SpeechUsage[] = [];
    const tts = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
    });
    const s = await tts.synthesize('Your build finished.', 'bf_emma');
    const chunks = await drain(s.iterator);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://api.deepinfra.com/v1/text-to-speech/bf_emma/stream?output_format=pcm',
    );
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body as string)).toEqual({
      text: 'Your build finished.',
      model_id: DEEPINFRA_KOKORO_MODEL,
      output_format: 'pcm',
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual(new Array(300).fill(5));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      provider: 'deepinfra',
      model: DEEPINFRA_KOKORO_MODEL,
      characters: 20,
    });
    expect(usage[0]!.usd).toBeCloseTo(20 * 0.99e-6, 12);
  });

  test('a reply is one request per sentence, the next started while the first plays, heard in order', async () => {
    const releases: Array<() => void> = [];
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const n = bodies.push(JSON.parse(init.body as string).text as string);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            releases[n - 1] = () => {
              c.enqueue(pcmBytes(10, n));
              c.close();
            };
          },
        }),
      );
    });
    const tts = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const reply = tts.openReply('af_heart');
    const heard = drain(reply.audio);
    reply.say('First sentence.');
    reply.say('Second sentence.');
    reply.end();
    await vi.waitFor(() => expect(bodies).toEqual(['First sentence.', 'Second sentence.']));
    releases[1]!();
    releases[0]!();
    const samples = (await heard).flatMap((c) => [...c.pcm]);
    expect(samples).toEqual([...new Array(10).fill(1), ...new Array(10).fill(2)]);
  });

  test('a refusal is thrown in DeepInfra’s words; no balance is the shared out-of-credits error', async () => {
    const refused = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn(
        async () => new Response(JSON.stringify({ detail: 'missing API key' }), { status: 401 }),
      ),
    });
    await expect(refused.synthesize('Hi.', 'af_heart')).rejects.toThrow(
      'DeepInfra refused speech: HTTP 401: missing API key',
    );
    const broke = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn(
        async () => new Response(JSON.stringify({ detail: 'Payment required' }), { status: 402 }),
      ),
    });
    const err = await broke.synthesize('Hi.', 'af_heart').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as Error).message).toMatch(/DeepInfra is out of credits/);
  });

  test('an empty audio stream is a failure, not silence', async () => {
    const tts = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn(async () => new Response(new Uint8Array(0))),
    });
    const s = await tts.synthesize('Hi.', 'af_heart');
    await expect(drain(s.iterator)).rejects.toThrow('DeepInfra returned an empty audio stream');
  });

  test('no key or no voice is refused before anything is sent', async () => {
    const fetchImpl = vi.fn();
    await expect(
      createDeepInfraTts({ apiKey: undefined, logger, fetchImpl }).synthesize('Hi.', 'af_heart'),
    ).rejects.toThrow(/no DeepInfra key/);
    await expect(
      createDeepInfraTts({ apiKey: KEY, logger, fetchImpl }).synthesize('Hi.'),
    ).rejects.toThrow(/no voice is chosen/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('voices are the ones DeepInfra’s description of the model lists, its named default first', async () => {
    const fetchImpl = vi.fn(async () => new Response(fixture('deepinfra-kokoro-model.json')));
    const tts = createDeepInfraTts({ apiKey: KEY, logger, fetchImpl });
    const voices = await tts.listVoices();
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://api.deepinfra.com/models/hexgrad/Kokoro-82M');
    expect(voices[0]).toEqual({ id: 'af_bella', name: 'Bella (American F)' });
    expect(voices.filter((v) => v.id === 'af_bella')).toHaveLength(1);
    expect(voices.map((v) => v.id)).toContain('bf_emma');
    expect(voices.find((v) => v.id === 'bm_george')!.name).toBe('George (British M)');
    expect(voices).toHaveLength(54);
  });

  test('a description with no voices says so', async () => {
    const tts = createDeepInfraTts({
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn(async () => new Response('{}')),
    });
    await expect(tts.listVoices()).rejects.toThrow(/lists no voices/);
  });
});
