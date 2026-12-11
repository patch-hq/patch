// DeepInfra, Cartesia and Google Cloud text to speech behind the shared
// TtsBackend interface, against recorded response shapes: the exact request
// each makes, the 24 kHz PCM16 it hands on, the voices it lists, a refusal in
// the provider's own words, and what each bills. No network, no keys.

import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { TtsBackendId, TTS_BACKEND_PROVIDER, TTS_VOICE_SETTING } from '@patch/wire';
import { createDeepInfraTts, DEEPINFRA_MODELS } from '../src/audio/deepinfra-tts.js';
import { createCartesiaTts, CARTESIA_MODEL, CARTESIA_VERSION } from '../src/audio/cartesia-tts.js';
import { createGoogleTts, languageOfVoice } from '../src/audio/google-tts.js';
import { refusalText, wavToPcm16 } from '../src/audio/http-tts.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import {
  cascadeSpeechUsd,
  TTS_USD_PER_CHARACTER,
  type SpeechUsage,
} from '../src/audio/voiceCost.js';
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

/** A 16-bit mono WAV file, as Google's LINEAR16 answers. */
function wav(samples: number[], rate = 24_000, channels = 1): Uint8Array {
  const data = new Uint8Array(samples.length * 2);
  const dv = new DataView(data.buffer);
  samples.forEach((s, i) => dv.setInt16(i * 2, s, true));
  const out = new Uint8Array(44 + data.length);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 36 + data.length, true);
  out.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2 * channels, true);
  v.setUint16(32, 2 * channels, true);
  v.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  v.setUint32(40, data.length, true);
  out.set(data, 44);
  return out;
}

describe('the new engines are fully described', () => {
  test('each has a label, a voice setting, a key and a price', () => {
    for (const id of TtsBackendId.options) {
      expect(TTS_VOICE_SETTING[id]).toBeTruthy();
      if (id === 'kokoro') continue;
      expect(TTS_BACKEND_PROVIDER[id]).toBeTruthy();
    }
    for (const id of TtsBackendId.options.filter(
      (i) => i.startsWith('deepinfra-') || i === 'cartesia' || i.startsWith('google-'),
    )) {
      expect(TTS_USD_PER_CHARACTER[id as keyof typeof TTS_USD_PER_CHARACTER]).toBeGreaterThan(0);
    }
  });

  test('call-hour cost of speech by character (≈ 15 chars a second, 54,000 an hour)', () => {
    const hour = (backend: Parameters<typeof cascadeSpeechUsd>[0]['backend']): number | null =>
      cascadeSpeechUsd({ backend, characters: 54_000, audioSeconds: 3600 });
    expect(hour('deepinfra-kokoro')).toBeCloseTo(0.05346, 5);
    expect(hour('deepinfra-chatterbox')).toBeCloseTo(0.054, 5);
    expect(hour('deepinfra-orpheus')).toBeCloseTo(0.378, 5);
    expect(hour('deepinfra-inworld')).toBeCloseTo(1.35, 5);
    expect(hour('cartesia')).toBeCloseTo(2.7, 5);
    expect(hour('google-neural2')).toBeCloseTo(0.864, 5);
    expect(hour('google-chirp3')).toBeCloseTo(1.62, 5);
  });
});

describe('DeepInfraTtsBackend', () => {
  test('one request: OpenAI-compatible speech, pcm, whole samples handed on, billed by character', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(bodyOf([new Uint8Array([1, 0, 2]), new Uint8Array([0, 3, 0])]));
    const usage: SpeechUsage[] = [];
    const b = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-kokoro'],
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 7,
    });
    const chunks = await drain((await b.synthesize('Hello', 'bf_emma')).iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.deepinfra.com/v1/audio/speech');
    expect(init.method).toBe('POST');
    expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body)).toEqual({
      model: 'hexgrad/Kokoro-82M',
      input: 'Hello',
      voice: 'bf_emma',
      response_format: 'pcm',
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([1, 2, 3]);
    expect(usage).toEqual([
      {
        kind: 'tts',
        provider: 'deepinfra-kokoro',
        model: 'hexgrad/Kokoro-82M',
        characters: 5,
        at: 7,
        usd: 5 * (0.99 / 1_000_000),
      },
    ]);
  });

  test('each model asks for its own model id', async () => {
    const asked: string[] = [];
    for (const m of Object.values(DEEPINFRA_MODELS)) {
      const fetchImpl = vi.fn().mockResolvedValue(bodyOf([new Uint8Array([1, 0])]));
      const b = createDeepInfraTts({ model: m, apiKey: KEY, logger, fetchImpl });
      await b.synthesize('x', 'default');
      asked.push(JSON.parse(fetchImpl.mock.calls[0]![1].body).model as string);
      expect(b.id).toBe(m.id);
    }
    expect(asked).toEqual([
      'hexgrad/Kokoro-82M',
      'ResembleAI/chatterbox-turbo',
      'canopylabs/orpheus-3b-0.1-ft',
      'inworld-ai/realtime-tts-1.5-mini',
    ]);
  });

  test('Chatterbox sends no voice for its default, and lists the account’s cloned voices after it', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(bodyOf([new Uint8Array([1, 0])]))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            voices: [{ user_id: 'u', voice_id: 'abcd1234', name: 'John Doe', description: '' }],
          }),
        ),
      );
    const b = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-chatterbox'],
      apiKey: KEY,
      logger,
      fetchImpl,
    });
    await b.synthesize('x', 'default');
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).not.toHaveProperty('voice');
    const voices = await b.listVoices();
    expect(fetchImpl.mock.calls[1]![0]).toBe('https://api.deepinfra.com/v1/voices');
    expect(voices.map((v) => v.id)).toEqual(['default', 'abcd1234']);
  });

  test('named models list the voices their page names, first is the default', async () => {
    const orpheus = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-orpheus'],
      apiKey: undefined,
      logger,
    });
    expect((await orpheus.listVoices())[0]!.id).toBe('tara');
  });

  test('no key and no voice throw without a request', async () => {
    const fetchImpl = vi.fn();
    const model = DEEPINFRA_MODELS['deepinfra-orpheus'];
    const noKey = createDeepInfraTts({ model, apiKey: undefined, logger, fetchImpl });
    expect(noKey.isReady()).toBe(false);
    await expect(noKey.synthesize('x', 'tara')).rejects.toThrow(/no DeepInfra key/);
    const noVoice = createDeepInfraTts({ model, apiKey: KEY, logger, fetchImpl });
    await expect(noVoice.synthesize('x')).rejects.toThrow(/no voice is chosen/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('402 is the out-of-credits limit; other refusals carry DeepInfra’s words', async () => {
    const model = DEEPINFRA_MODELS['deepinfra-kokoro'];
    const broke = createDeepInfraTts({
      model,
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(new Response('{}', { status: 402 })),
    });
    const err = await broke.synthesize('x', 'af_heart').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as Error).message).toMatch(/DeepInfra is out of credits/);
    const bad = createDeepInfraTts({
      model,
      apiKey: KEY,
      logger,
      fetchImpl: vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ detail: [{ msg: 'unknown voice' }] }), { status: 422 }),
        ),
    });
    await expect(bad.synthesize('x', 'zz')).rejects.toThrow(
      /DeepInfra refused speech: HTTP 422: unknown voice/,
    );
  });

  test('a WAV header where raw PCM was asked for is an error, not noise', async () => {
    const b = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-kokoro'],
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(bodyOf([wav([1, 2, 3])])),
    });
    const s = await b.synthesize('x', 'af_heart');
    await expect(drain(s.iterator)).rejects.toThrow(/WAV container/);
  });

  test('Inworld answers a run of WAV files: their samples are handed on, split anywhere', async () => {
    const a = wav([1, 2, 3]);
    const c = wav([-4, 5]);
    const whole = new Uint8Array([...a, ...c]);
    // The body cut mid-header and mid-data: the samples still come out whole.
    const parts = [whole.slice(0, 20), whole.slice(20, 50), whole.slice(50)];
    const b = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-inworld'],
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(bodyOf(parts)),
    });
    const s = await b.synthesize('x', 'Ashley');
    const pcm = (await drain(s.iterator)).flatMap((ch) => [
      ...new Int16Array(ch.pcm.slice().buffer),
    ]);
    expect(pcm).toEqual([1, 2, 3, -4, 5]);
  });

  test('Inworld audio at another rate, or cut short, is an error naming it', async () => {
    const wrongRate = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-inworld'],
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(bodyOf([wav([1], 16_000)])),
    });
    await expect(drain((await wrongRate.synthesize('x', 'Ashley')).iterator)).rejects.toThrow(
      /not PCM16 mono at 24000 Hz/,
    );
    const cut = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-inworld'],
      apiKey: KEY,
      logger,
      fetchImpl: vi.fn().mockResolvedValue(bodyOf([wav([1, 2, 3]).slice(0, 48)])),
    });
    await expect(drain((await cut.synthesize('x', 'Ashley')).iterator)).rejects.toThrow(
      /part-way through a WAV file/,
    );
  });

  test('a reply is one request per sentence, in order', async () => {
    const fetchImpl = vi.fn().mockImplementation(async (_u: string, init: { body: string }) => {
      const text = (JSON.parse(init.body) as { input: string }).input;
      return bodyOf([new Uint8Array([text === 'One.' ? 1 : 2, 0])]);
    });
    const b = createDeepInfraTts({
      model: DEEPINFRA_MODELS['deepinfra-kokoro'],
      apiKey: KEY,
      logger,
      fetchImpl,
    });
    const reply = b.openReply('af_heart');
    reply.say('One.');
    reply.say('Two.');
    reply.end();
    const chunks = await drain(reply.audio);
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([1, 2]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('CartesiaTtsBackend', () => {
  test('one request: /tts/bytes, raw pcm_s16le at 24 kHz, billed by character', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(bodyOf([new Uint8Array([4, 0, 5, 0])]));
    const usage: SpeechUsage[] = [];
    const b = createCartesiaTts({
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 3,
    });
    const chunks = await drain((await b.synthesize('Hi there', 'voice-1')).iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.cartesia.ai/tts/bytes');
    expect(init.headers).toMatchObject({
      authorization: `Bearer ${KEY}`,
      'cartesia-version': CARTESIA_VERSION,
    });
    expect(JSON.parse(init.body)).toEqual({
      model_id: CARTESIA_MODEL,
      transcript: 'Hi there',
      voice: { id: 'voice-1' },
      output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: 24000 },
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([4, 5]);
    expect(usage[0]).toMatchObject({ provider: 'cartesia', characters: 8, usd: 8 * 0.00005 });
  });

  test('lists every page of English voices', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'a', name: 'Alice', language: 'en' }],
            has_more: true,
            next_page: 'a',
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'b', name: 'Bob', language: 'en' }],
            has_more: false,
            next_page: null,
          }),
        ),
      );
    const voices = await createCartesiaTts({ apiKey: KEY, logger, fetchImpl }).listVoices();
    expect(voices).toEqual([
      { id: 'a', name: 'Alice', category: 'en' },
      { id: 'b', name: 'Bob', category: 'en' },
    ]);
    expect(fetchImpl.mock.calls[0]![0]).toBe(
      'https://api.cartesia.ai/voices?limit=100&language=en',
    );
    expect(fetchImpl.mock.calls[1]![0]).toContain('starting_after=a');
  });

  test('no key, no voice, and a refusal all say so', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Credits exhausted' }), { status: 402 }),
      );
    const noKey = createCartesiaTts({ apiKey: undefined, logger, fetchImpl });
    expect(noKey.isReady()).toBe(false);
    await expect(noKey.synthesize('x', 'v')).rejects.toThrow(/no Cartesia key/);
    const b = createCartesiaTts({ apiKey: KEY, logger, fetchImpl });
    await expect(b.synthesize('x')).rejects.toThrow(/no voice is chosen/);
    await expect(b.synthesize('x', 'v')).rejects.toThrow(
      /Cartesia refused speech: HTTP 402: Credits exhausted/,
    );
  });
});

describe('GoogleTtsBackend', () => {
  test('one request: text:synthesize LINEAR16 at 24 kHz, key in a header, WAV header taken off', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ audioContent: Buffer.from(wav([10, -20, 30])).toString('base64') }),
        ),
      );
    const usage: SpeechUsage[] = [];
    const b = createGoogleTts({
      id: 'google-chirp3',
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 1,
    });
    const chunks = await drain((await b.synthesize('Hello', 'en-GB-Chirp3-HD-Aoede')).iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://texttospeech.googleapis.com/v1/text:synthesize');
    expect(url).not.toContain(KEY);
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    expect(JSON.parse(init.body)).toEqual({
      input: { text: 'Hello' },
      voice: { languageCode: 'en-GB', name: 'en-GB-Chirp3-HD-Aoede' },
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000 },
    });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([10, -20, 30]);
    expect(usage[0]).toMatchObject({
      provider: 'google-chirp3',
      characters: 5,
      usd: 5 * (30 / 1_000_000),
    });
  });

  test('lists only this engine’s English voices', async () => {
    const list = JSON.stringify({
      voices: [
        { name: 'en-GB-Neural2-B', ssmlGender: 'MALE' },
        { name: 'en-GB-Neural2-A', ssmlGender: 'FEMALE' },
        { name: 'en-US-Chirp3-HD-Kore' },
        { name: 'fr-FR-Neural2-A' },
        { name: 'en-GB-Standard-A' },
      ],
    });
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(list));
    const neural = await createGoogleTts({
      id: 'google-neural2',
      apiKey: KEY,
      logger,
      fetchImpl,
    }).listVoices();
    expect(neural).toEqual([
      { id: 'en-GB-Neural2-A', name: 'A', category: 'en-GB' },
      { id: 'en-GB-Neural2-B', name: 'B', category: 'en-GB' },
    ]);
    const chirp = await createGoogleTts({
      id: 'google-chirp3',
      apiKey: KEY,
      logger,
      fetchImpl,
    }).listVoices();
    expect(chirp).toEqual([{ id: 'en-US-Chirp3-HD-Kore', name: 'Kore', category: 'en-US' }]);
  });

  test('a refusal carries Google’s status and words; no key and no voice throw', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 403, status: 'PERMISSION_DENIED', message: 'API has not been enabled' },
        }),
        { status: 403 },
      ),
    );
    const b = createGoogleTts({ id: 'google-neural2', apiKey: KEY, logger, fetchImpl });
    await expect(b.synthesize('x', 'en-GB-Neural2-A')).rejects.toThrow(
      /Google refused speech: HTTP 403: PERMISSION_DENIED API has not been enabled/,
    );
    await expect(b.synthesize('x')).rejects.toThrow(/no voice is chosen/);
    const noKey = createGoogleTts({ id: 'google-neural2', apiKey: undefined, logger, fetchImpl });
    expect(noKey.isReady()).toBe(false);
    await expect(noKey.synthesize('x', 'en-GB-Neural2-A')).rejects.toThrow(
      /no Google Cloud Speech key/,
    );
  });

  test('audio at another rate is an error, not resampled on a guess', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ audioContent: Buffer.from(wav([1], 16_000)).toString('base64') }),
        ),
      );
    const b = createGoogleTts({ id: 'google-neural2', apiKey: KEY, logger, fetchImpl });
    await expect(b.synthesize('x', 'en-GB-Neural2-A')).rejects.toThrow(/not PCM16 mono at 24000/);
  });

  test('an empty answer is a failure', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}'));
    const b = createGoogleTts({ id: 'google-neural2', apiKey: KEY, logger, fetchImpl });
    await expect(b.synthesize('x', 'en-GB-Neural2-A')).rejects.toThrow(/no audio/);
  });
});

describe('shared helpers', () => {
  test('refusalText reads the shapes providers use, else the raw text', () => {
    expect(refusalText(400, JSON.stringify({ error: 'bad' }))).toBe('HTTP 400: bad');
    expect(refusalText(500, 'plain')).toBe('HTTP 500: plain');
    expect(refusalText(404, '')).toBe('HTTP 404');
  });
  test('wavToPcm16 refuses stereo and reads a streamed (zero-size) data chunk to the end', () => {
    const fail = (m: string): Error => new Error(m);
    expect(() => wavToPcm16(wav([1, 2], 24_000, 2), 24_000, 'X', fail)).toThrow(/not PCM16 mono/);
    const streamed = wav([7, 8]);
    new DataView(streamed.buffer).setUint32(40, 0, true);
    expect([...new Int16Array(wavToPcm16(streamed, 24_000, 'X', fail).slice().buffer)]).toEqual([
      7, 8,
    ]);
  });
  test('languageOfVoice', () => {
    expect(languageOfVoice('en-GB-Neural2-B')).toBe('en-GB');
    expect(languageOfVoice('nonsense')).toBeUndefined();
  });
});
