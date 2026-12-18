// ElevenLabs speech-out backend: request shape, streaming, usage, loud failures.
// Every request is a stub — nothing here reaches the provider or spends credits.

import { describe, test, expect, vi } from 'vitest';
import pino from 'pino';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ELEVENLABS_ANNOUNCE_MODEL,
  ELEVENLABS_LIVE_MODEL,
  createElevenLabs,
} from '../src/audio/elevenlabs.js';
import { createTtsRouter, sentenceReply, type TtsBackend } from '../src/audio/tts.js';
import { TtsBackendId } from '@patch/wire';
import { speechCostUsd, type SpeechUsage } from '../src/audio/voiceCost.js';
import { createVoiceLedger } from '../src/audio/voiceLedger.js';

const logger = pino({ level: 'silent' });

const streamOf = (...parts: number[][]): Response =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const p of parts) c.enqueue(new Uint8Array(p));
        c.close();
      },
    }),
    { status: 200 },
  );

async function drain(it: AsyncIterableIterator<{ pcm: Int16Array; first: boolean }>) {
  const out: { pcm: Int16Array; first: boolean }[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe('ElevenLabsBackend.synthesize', () => {
  test('requests 24 kHz PCM from the streaming endpoint with the live model', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0, 2, 0]));
    const usage: SpeechUsage[] = [];
    const b = createElevenLabs({
      apiKey: 'k'.repeat(20),
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 5,
    });
    const s = await b.synthesize('Hello', 'voice1', { purpose: 'live' });
    const chunks = await drain(s.iterator);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/voice1/stream?output_format=pcm_24000',
    );
    expect(init.headers['xi-api-key']).toBe('k'.repeat(20));
    expect(JSON.parse(init.body)).toEqual({ text: 'Hello', model_id: ELEVENLABS_LIVE_MODEL });
    expect(chunks).toHaveLength(1);
    expect([...chunks[0]!.pcm]).toEqual([1, 2]);
    expect(chunks[0]!.first).toBe(true);
    expect(usage).toEqual([
      {
        kind: 'tts',
        provider: 'elevenlabs',
        model: ELEVENLABS_LIVE_MODEL,
        characters: 5,
        at: 5,
        usd: speechCostUsd(ELEVENLABS_LIVE_MODEL, 5),
      },
    ]);
  });

  test('the call model speaks a conversation and the speech model everything else', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0]));
    const b = createElevenLabs({
      apiKey: 'k'.repeat(20),
      getModel: () => 'eleven_turbo_v2_5',
      getSpeechModel: () => 'eleven_v4',
      logger,
      fetchImpl,
    });
    await b.synthesize('Hi', 'v', { purpose: 'announce' });
    await b.synthesize('Hi', 'v', { purpose: 'live' });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).model_id).toBe('eleven_v4');
    expect(JSON.parse(fetchImpl.mock.calls[1]![1].body).model_id).toBe('eleven_turbo_v2_5');
  });

  test('a call model chosen in Settings leaves speech outside a call on its default', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0]));
    const b = createElevenLabs({
      apiKey: 'k'.repeat(20),
      getModel: () => 'eleven_turbo_v2_5',
      logger,
      fetchImpl,
    });
    await b.synthesize('Hi', 'v', { purpose: 'announce' });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).model_id).toBe(ELEVENLABS_ANNOUNCE_MODEL);
  });

  test('announcements use the higher-quality model', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0]));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await b.synthesize('Dinner is ready', 'v', { purpose: 'announce' });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).model_id).toBe(ELEVENLABS_ANNOUNCE_MODEL);
  });

  test('a conversation defaults to Flash v2.5, an announcement to v4, each priced at the rate ElevenLabs lists', () => {
    expect(ELEVENLABS_LIVE_MODEL).toBe('eleven_flash_v2_5');
    expect(ELEVENLABS_ANNOUNCE_MODEL).toBe('eleven_v4');
    // Per character, from each model's `character_cost_multiplier` in GET /v1/models.
    expect(speechCostUsd('eleven_v4_turbo', 1000)).toBe(speechCostUsd('eleven_flash_v2_5', 1000));
    expect(speechCostUsd('eleven_v3_conversational', 1000)).toBe(
      speechCostUsd('eleven_flash_v2_5', 1000),
    );
    expect(speechCostUsd('eleven_v4', 1000)).toBe(speechCostUsd('eleven_multilingual_v2', 1000));
    expect(speechCostUsd('eleven_v4', 1000)).not.toBeNull();
  });

  test('a sample split across network chunks is rejoined', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0, 2], [0, 3, 0]));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    const chunks = await drain((await b.synthesize('x', 'v')).iterator);
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual([1, 2, 3]);
    expect(chunks.map((c) => c.first)).toEqual([true, false]);
  });

  test('no key: throws, makes no request', async () => {
    const fetchImpl = vi.fn();
    const b = createElevenLabs({ apiKey: () => undefined, logger, fetchImpl });
    await expect(b.synthesize('x', 'v')).rejects.toThrow(/the account has no ElevenLabs key/);
    expect(b.isReady()).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('no voice chosen: throws, makes no request', async () => {
    const fetchImpl = vi.fn();
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await expect(b.synthesize('x')).rejects.toThrow(/no voice is chosen/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('a quota refusal is the out-of-credits error, and records no usage', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ detail: { status: 'quota_exceeded', message: 'out of credits' } }),
          { status: 401 },
        ),
      );
    const onUsage = vi.fn();
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl, onUsage });
    await expect(b.synthesize('x', 'v')).rejects.toThrow(
      'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.',
    );
    expect(onUsage).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('an empty stream is an error, not silence', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf());
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await expect(drain((await b.synthesize('x', 'v')).iterator)).rejects.toThrow(/empty audio/);
  });

  test('a transport failure is an error', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await expect(b.synthesize('x', 'v')).rejects.toThrow('ElevenLabs: could not be reached');
  });

  test('cancel stops the stream without an error', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(streamOf([1, 0]));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    const s = await b.synthesize('x', 'v');
    await s.cancel();
    await expect(drain(s.iterator)).resolves.toEqual([]);
  });
});

describe('ElevenLabsBackend.listVoices', () => {
  test('lists account voices including cloned ones', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          voices: [
            { voice_id: 'a', name: 'Rachel', category: 'premade' },
            { voice_id: 'b', name: 'Mine', category: 'cloned' },
          ],
        }),
      ),
    );
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    expect(await b.listVoices()).toEqual([
      { id: 'a', name: 'Rachel', category: 'premade' },
      { id: 'b', name: 'Mine', category: 'cloned' },
    ]);
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://api.elevenlabs.io/v1/voices');
  });

  test('a refusal throws', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('nope', { status: 401 }));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await expect(b.listVoices()).rejects.toThrow('ElevenLabs: the key was refused');
  });
});

describe('createTtsRouter', () => {
  const fake = (id: TtsBackendId): TtsBackend => ({
    id,
    synthesize: vi.fn().mockRejectedValue(new Error(`${id} down`)),
    openReply: vi.fn(),
    listVoices: vi.fn().mockResolvedValue([]),
    isReady: () => id === 'kokoro',
    close: vi.fn().mockResolvedValue(undefined),
  });

  test('uses only the chosen engine and never falls back when it fails', async () => {
    const backends = Object.fromEntries(TtsBackendId.options.map((id) => [id, fake(id)])) as Record<
      TtsBackendId,
      TtsBackend
    >;
    let choice: TtsBackendId = 'elevenlabs';
    const tts = createTtsRouter(backends, () => choice);
    await expect(tts.synthesize('x', 'v')).rejects.toThrow('elevenlabs down');
    expect(tts.isReady()).toBe(false);
    for (const id of TtsBackendId.options.filter((i) => i !== 'elevenlabs' && i !== 'kokoro')) {
      choice = id;
      await expect(tts.synthesize('x', 'v')).rejects.toThrow(`${id} down`);
    }
    choice = 'kokoro';
    await expect(tts.synthesize('x', 'v')).rejects.toThrow('kokoro down');
    expect(tts.isReady()).toBe(true);
    // Each engine was asked only when chosen; none was tried instead of another.
    for (const b of Object.values(backends)) expect(b.synthesize).toHaveBeenCalledTimes(1);
    await tts.close();
    for (const b of Object.values(backends)) expect(b.close).toHaveBeenCalled();
  });
});

describe('createTtsRouter — the voice', () => {
  test('a caller that names no voice speaks in the account’s voice for the chosen engine; a named one is kept', async () => {
    const asked: Array<[TtsBackendId, string | undefined]> = [];
    const engine = (id: TtsBackendId): TtsBackend => ({
      id,
      synthesize: vi.fn(async (_t: string, voice?: string) => {
        asked.push([id, voice]);
        return { iterator: (async function* () {})(), cancel: async () => undefined };
      }),
      openReply: vi.fn((voice?: string) => {
        asked.push([id, voice]);
        return sentenceReply(async () => ({
          iterator: (async function* () {})(),
          cancel: async () => undefined,
        }));
      }),
      listVoices: vi.fn().mockResolvedValue([]),
      isReady: () => true,
      close: vi.fn().mockResolvedValue(undefined),
    });
    const backends = Object.fromEntries(
      TtsBackendId.options.map((id) => [id, engine(id)]),
    ) as Record<TtsBackendId, TtsBackend>;
    let choice: TtsBackendId = 'deepgram';
    const voiceFor = (id: TtsBackendId): string | undefined =>
      ({ deepgram: 'aura-2-thalia-en', gemini: 'Kore' })[id as 'deepgram' | 'gemini'];
    const tts = createTtsRouter(backends, () => choice, voiceFor);
    await tts.synthesize('Build finished.');
    tts.openReply();
    await tts.synthesize('Build finished.', 'aura-2-draco-en');
    choice = 'gemini';
    await tts.synthesize('Build finished.');
    expect(asked).toEqual([
      ['deepgram', 'aura-2-thalia-en'],
      ['deepgram', 'aura-2-thalia-en'],
      ['deepgram', 'aura-2-draco-en'],
      ['gemini', 'Kore'],
    ]);
  });
});

describe('speech in the voice ledger', () => {
  test('counts toward spend, not calls, and survives a reload', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'u.jsonl');
    const now = Date.UTC(2026, 9, 29);
    const ledger = createVoiceLedger(path);
    ledger.recordSpeech({
      kind: 'tts',
      provider: 'elevenlabs',
      model: ELEVENLABS_LIVE_MODEL,
      characters: 600,
      at: now,
      usd: speechCostUsd(ELEVENLABS_LIVE_MODEL, 600),
    });
    // Flash: half a credit a character at $0.08 per 1,000 credits, $0.04 per 1,000 characters.
    const expected = 600 * (0.04 / 1_000);
    const t = createVoiceLedger(path).totals(now);
    expect(t.monthCalls).toBe(0);
    expect(t.monthUsd).toBeCloseTo(expected, 8);
    expect(t.allUsd).toBeCloseTo(expected, 8);
    expect(readFileSync(path, 'utf8')).toContain('"kind":"tts"');
  });

  test('an unknown model is priced null, never guessed', () => {
    expect(speechCostUsd('eleven_mystery', 100)).toBeNull();
  });
});

describe('ElevenLabsBackend Voice Design', () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  test('designVoicePreviews posts the description and records usage', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json({
        previews: [{ generated_voice_id: 'g1', audio_base_64: 'AAA=', duration_secs: 2 }],
        text: 'hello',
      }),
    );
    const usage: SpeechUsage[] = [];
    const b = createElevenLabs({
      apiKey: 'k'.repeat(20),
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
      now: () => 7,
    });
    const out = await b.designVoicePreviews('a calm voice');
    expect(fetchImpl.mock.calls[0]![0]).toBe('https://api.elevenlabs.io/v1/text-to-voice/design');
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).voice_description).toBe('a calm voice');
    expect(out).toEqual([
      { generatedVoiceId: 'g1', audioBase64: 'AAA=', durationSecs: 2, text: 'hello' },
    ]);
    expect(usage).toHaveLength(1);
    expect(usage[0]!.characters).toBe(5);
  });

  test('a refused design throws with the provider reason', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        json({ detail: { status: 'quota_exceeded', message: 'no credits' } }, 401),
      );
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    await expect(b.designVoicePreviews('x')).rejects.toThrow(/ElevenLabs is out of credits/);
  });

  test('saveDesignedVoice returns the new voice id', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ voice_id: 'v9' }));
    const b = createElevenLabs({ apiKey: 'k'.repeat(20), logger, fetchImpl });
    const v = await b.saveDesignedVoice({
      name: 'Patch',
      description: 'd',
      generatedVoiceId: 'g1',
    });
    expect(v.id).toBe('v9');
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toEqual({
      voice_name: 'Patch',
      voice_description: 'd',
      generated_voice_id: 'g1',
    });
  });
});

describe('createTtsRouter — nothing unspeakable reaches an engine', () => {
  test('every engine is given text without emoji, for a whole reply and for a clip', async () => {
    const ids: TtsBackendId[] = ['kokoro', 'elevenlabs', 'openai', 'gemini', 'deepgram'];
    const got: Array<[TtsBackendId, string]> = [];
    const engine = (id: TtsBackendId): TtsBackend => ({
      id,
      synthesize: vi.fn(async (text: string) => {
        got.push([id, text]);
        return { iterator: (async function* () {})(), cancel: async () => undefined };
      }),
      openReply: vi.fn(() => ({
        say: (s: string) => got.push([id, s]),
        end: () => undefined,
        cancel: async () => undefined,
        audio: (async function* () {})(),
      })),
      listVoices: vi.fn().mockResolvedValue([]),
      isReady: () => true,
      close: vi.fn().mockResolvedValue(undefined),
    });
    const backends = Object.fromEntries(ids.map((id) => [id, engine(id)])) as Record<
      TtsBackendId,
      TtsBackend
    >;
    let choice: TtsBackendId = 'kokoro';
    const tts = createTtsRouter(backends, () => choice);
    for (const id of ids) {
      choice = id;
      tts.openReply().say('Trains are great 🚂.');
      await tts.synthesize('All aboard 🚂🇬🇧');
    }
    expect(got).toHaveLength(ids.length * 2);
    for (const [, text] of got)
      expect(text).not.toMatch(/\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u);
    expect(got.map(([, t]) => t.trim())).toContain('Trains are great .');
  });
});
