// voiceCatalog.ts — each voice provider's models and voices, read from its own
// API with this host's key (spec/07 § The voice agent, § Direct calls).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_VOICE_AGENT,
  GEMINI_VOICES,
  OPENAI_TTS_VOICES,
  OPENAI_VOICES,
  voiceModelPrice,
} from '@patch/wire/audio';
import {
  VoiceCatalogStore,
  readVoiceCatalog,
  voiceAgentChoiceRefusal,
  type CatalogFetch,
} from '../src/audio/voiceCatalog.js';

/** A fetch answering each path from `routes`; anything else is a 404. */
function fakeFetch(routes: Record<string, unknown>): CatalogFetch & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    calls.push(`${u.pathname}${u.search} ${JSON.stringify(init.headers)}`);
    const body = routes[`${u.pathname}${u.search}`] ?? routes[u.pathname];
    if (body === undefined) return new Response('nope', { status: 404 });
    if (body instanceof Response) return body;
    return Response.json(body);
  }) as CatalogFetch & { calls: string[] };
  fn.calls = calls;
  return fn;
}

describe('every call model Settings offers has a price', () => {
  const pricedGemini = [
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-3.1-flash-live-preview',
    'gemini-3.8-live',
    'gemini-3.8-live-extended-thinking',
  ];
  const pricedOpenai = [
    'gpt-realtime-2.1',
    'gpt-realtime-2.1-mini',
    'gpt-realtime-2',
    'gpt-realtime-1.5',
    'gpt-realtime',
    'gpt-realtime-mini',
  ];

  test('Gemini: a Live model with no price is not offered, the priced ones all are', async () => {
    const fetchImpl = fakeFetch({
      '/v1beta/models': {
        models: [...pricedGemini, 'gemini-9-live-unpriced'].map((id) => ({
          name: `models/${id}`,
          supportedGenerationMethods: ['bidiGenerateContent'],
        })),
      },
    });
    const read = await readVoiceCatalog('gemini', 'k', { fetchImpl });
    expect(read.models!.map((m) => m.id.replace(/^models\//, '')).sort()).toEqual(
      [...pricedGemini].sort(),
    );
    for (const m of read.models!) expect(voiceModelPrice(m.id)).toBeDefined();
  });

  test('OpenAI: a Realtime model with no price is not offered, the priced ones all are', async () => {
    const fetchImpl = fakeFetch({
      '/v1/models': {
        data: [...pricedOpenai, 'gpt-realtime-9-unpriced', 'gpt-4o'].map((id) => ({ id })),
      },
    });
    const read = await readVoiceCatalog('openai', 'k', { fetchImpl });
    expect(read.models!.map((m) => m.id).sort()).toEqual([...pricedOpenai].sort());
    for (const m of read.models!) expect(voiceModelPrice(m.id)).toBeDefined();
  });
});

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8'));

describe('readVoiceCatalog', () => {
  test('Deepgram: the Aura-2 model and its voices from Deepgram’s model list, with the key', async () => {
    const fetchImpl = fakeFetch({ '/v1/models': fixture('deepgram-models.json') });
    const read = await readVoiceCatalog('deepgram', 'dg-key', { fetchImpl });
    expect(read.speechModels).toEqual([{ id: 'aura-2', label: 'Aura-2' }]);
    expect(read.voices?.map((v) => v.id)).toEqual([
      'aura-2-thalia-en',
      'aura-2-andromeda-en',
      'aura-2-draco-en',
      'aura-2-agathe-fr',
    ]);
    expect(fetchImpl.calls[0]).toContain('"authorization":"Token dg-key"');
  });

  test('DeepInfra: the Kokoro model and the voices its description lists, its default first', async () => {
    const fetchImpl = fakeFetch({
      '/models/hexgrad/Kokoro-82M': fixture('deepinfra-kokoro-model.json'),
    });
    const read = await readVoiceCatalog('deepinfra', 'di-key', { fetchImpl });
    expect(read.speechModels).toEqual([{ id: 'hexgrad/Kokoro-82M', label: 'hexgrad/Kokoro-82M' }]);
    expect(read.voices?.[0]).toEqual({ id: 'af_bella', label: 'Bella (American F)' });
    expect(read.voices).toHaveLength(54);
    expect(fetchImpl.calls[0]).toContain('"authorization":"Bearer di-key"');
  });

  test('Gemini: only Live models, every page, with the documented voices', async () => {
    const fetchImpl = fakeFetch({
      '/v1beta/models?pageSize=1000': {
        models: [
          {
            name: 'models/gemini-3.8-live-extended-thinking',
            displayName: 'Live B',
            supportedGenerationMethods: ['bidiGenerateContent'],
          },
          { name: 'models/gemini-text', supportedGenerationMethods: ['generateContent'] },
        ],
        nextPageToken: 'p2',
      },
      '/v1beta/models?pageSize=1000&pageToken=p2': {
        models: [
          {
            name: 'models/gemini-3.8-live',
            displayName: 'Live A',
            supportedGenerationMethods: ['generateContent', 'bidiGenerateContent'],
          },
        ],
      },
    });
    const read = await readVoiceCatalog('gemini', 'g-key', { fetchImpl });
    expect(read.models).toEqual([
      { id: 'models/gemini-3.8-live', label: 'Live A' },
      { id: 'models/gemini-3.8-live-extended-thinking', label: 'Live B' },
    ]);
    expect(read.voices?.map((v) => v.id)).toEqual([...GEMINI_VOICES]);
    expect(fetchImpl.calls[0]).toContain('"x-goog-api-key":"g-key"');
  });

  test('Gemini and OpenAI offer only models that can run a call', async () => {
    const live = (name: string, extra: Record<string, unknown> = {}) => ({
      name: `models/${name}`,
      displayName: name,
      supportedGenerationMethods: ['bidiGenerateContent'],
      ...extra,
    });
    const gemini = await readVoiceCatalog('gemini', 'g', {
      fetchImpl: fakeFetch({
        '/v1beta/models?pageSize=1000': {
          models: [
            live('gemini-3.8-live'),
            live('gemini-3.8-live-translate'),
            live('gemini-3.8-live-transcribe'),
            live('gemini-robotics-live'),
            live('genie-live'),
            live('gemini-old-live', { description: 'Deprecated: use gemini-live.' }),
          ],
        },
      }),
    });
    expect(gemini.models?.map((m) => m.id)).toEqual(['models/gemini-3.8-live']);
    const openai = await readVoiceCatalog('openai', 'o', {
      fetchImpl: fakeFetch({
        '/v1/models': {
          data: [
            { id: 'gpt-realtime-2.1' },
            { id: 'gpt-realtime-whisper' },
            { id: 'gpt-realtime-translate' },
            { id: 'gpt-4o-transcribe-realtime' },
          ],
        },
      }),
    });
    expect(openai.models?.map((m) => m.id)).toEqual(['gpt-realtime-2.1']);
  });

  test('OpenAI: realtime models (not transcription ones) and speech models, with the documented voices', async () => {
    const fetchImpl = fakeFetch({
      '/v1/models': {
        data: [
          { id: 'gpt-realtime-2.1' },
          { id: 'gpt-4o-mini' },
          { id: 'tts-1' },
          { id: 'gpt-4o-mini-tts' },
          { id: 'gpt-realtime-2.1-mini' },
          { id: 'gpt-4o-transcribe-realtime' },
        ],
      },
    });
    const read = await readVoiceCatalog('openai', 'o-key', { fetchImpl });
    expect(read.models?.map((m) => m.id)).toEqual(['gpt-realtime-2.1', 'gpt-realtime-2.1-mini']);
    expect(read.voices?.map((v) => v.id)).toEqual([...OPENAI_VOICES]);
    expect(read.speechModels?.map((m) => m.id)).toEqual(['gpt-4o-mini-tts', 'tts-1']);
    expect(read.speechVoices?.map((v) => v.id)).toEqual([...OPENAI_TTS_VOICES]);
    expect(fetchImpl.calls[0]).toContain('"authorization":"Bearer o-key"');
  });

  test('ElevenLabs: agent LLMs (not deprecated), every page of voices, and speech models', async () => {
    const fetchImpl = fakeFetch({
      '/v1/convai/llm/list': {
        llms: [{ llm: 'claude-haiku-4-5' }, { llm: 'gpt-old', deprecation_info: { at: 1 } }],
      },
      '/v2/voices?page_size=100': {
        voices: [{ voice_id: 'v2', name: 'Zed', category: 'premade' }],
        has_more: true,
        next_page_token: 't2',
      },
      '/v2/voices?page_size=100&next_page_token=t2': {
        voices: [{ voice_id: 'v1', name: 'Mine', category: 'generated' }],
        has_more: false,
        next_page_token: null,
      },
      '/v1/models': [
        {
          model_id: 'eleven_v3_conversational',
          name: 'Eleven v3 conversational',
          can_do_text_to_speech: true,
        },
        { model_id: 'eleven_sts', name: 'STS', can_do_text_to_speech: false },
      ],
    });
    const read = await readVoiceCatalog('elevenlabs', 'e-key', { fetchImpl });
    expect(read.models).toEqual([{ id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' }]);
    expect(read.voices).toEqual([
      { id: 'v1', label: 'Mine (designed)' },
      { id: 'v2', label: 'Zed' },
    ]);
    expect(read.speechModels).toEqual([
      { id: 'eleven_v3_conversational', label: 'Eleven v3 conversational' },
    ]);
    // ElevenLabs' API lists no speech to text models: Scribe's documented one.
    expect(read.transcriptionModels).toEqual([{ id: 'scribe_v2', label: 'scribe_v2' }]);
  });

  test('Groq: its active Whisper models, read from its API', async () => {
    const fetchImpl = fakeFetch({
      '/openai/v1/models': {
        data: [
          { id: 'whisper-large-v3-turbo', active: true },
          { id: 'llama-3.3-70b-versatile', active: true },
          { id: 'whisper-large-v3', active: true },
          { id: 'distil-whisper-large-v3-en', active: false },
        ],
      },
    });
    const read = await readVoiceCatalog('groq', 'q-key', { fetchImpl });
    expect(read.transcriptionModels?.map((m) => m.id)).toEqual([
      'whisper-large-v3',
      'whisper-large-v3-turbo',
    ]);
    expect(fetchImpl.calls[0]).toContain('"authorization":"Bearer q-key"');
  });

  test('Local agent models leave out music, image, agent-preview, search-only and Responses-only models, and list a model once', async () => {
    const openai = await readVoiceCatalog('openai', 'o', {
      fetchImpl: fakeFetch({
        '/v1/models': {
          data: [
            { id: 'gpt-5.4' },
            { id: 'gpt-5.4' },
            { id: 'gpt-5.4-pro' },
            { id: 'gpt-5.2-pro-2025-12-11' },
            { id: 'gpt-5.3-codex' },
            { id: 'gpt-5-search-api' },
          ],
        },
      }),
    });
    expect(openai.localModels?.map((m) => m.id)).toEqual(['gpt-5.4']);

    const gemini = await readVoiceCatalog('gemini', 'g', {
      fetchImpl: fakeFetch({
        '/v1beta/models?pageSize=1000': {
          models: [
            'gemini-2.5-pro',
            'gemini-pro-latest',
            'lyria-3.5',
            'nano-banana-pro-preview',
            'gemini-nano-banana-2.1',
            'antigravity-preview-latest',
            'gemma-4-31b-it',
          ].map((n) => ({
            name: `models/${n}`,
            supportedGenerationMethods: ['generateContent'],
          })),
        },
      }),
    });
    expect(gemini.localModels?.map((m) => m.id).sort()).toEqual([
      'gemini-2.5-pro',
      'gemini-pro-latest',
      'gemma-4-31b-it',
    ]);
  });

  test('Local agent models: every text chat model each provider’s own list returns, priced or not', async () => {
    const openai = await readVoiceCatalog('openai', 'o', {
      fetchImpl: fakeFetch({
        '/v1/models': {
          data: [
            { id: 'gpt-6-luna' },
            { id: 'gpt-5-unpriced' },
            { id: 'gpt-9-x' },
            { id: 'text-embedding-3-small' },
            { id: 'gpt-4o-mini-tts' },
            { id: 'whisper-1' },
            { id: 'gpt-image-1' },
            { id: 'omni-moderation-latest' },
            { id: 'gpt-realtime-2.1' },
          ],
        },
      }),
    });
    expect(openai.localModels).toEqual([
      { id: 'gpt-5-unpriced', label: 'gpt-5-unpriced' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
      { id: 'gpt-9-x', label: 'gpt-9-x' },
    ]);

    const gemini = await readVoiceCatalog('gemini', 'g', {
      fetchImpl: fakeFetch({
        '/v1beta/models?pageSize=1000': {
          models: [
            {
              name: 'models/gemini-3.5-flash-lite',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-9-new',
              displayName: 'Gemini 9 New',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-3.5-flash-lite-embed',
              supportedGenerationMethods: ['embedContent'],
            },
          ],
        },
      }),
    });
    expect(gemini.localModels).toEqual([
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
      { id: 'gemini-9-new', label: 'Gemini 9 New' },
    ]);

    const groq = await readVoiceCatalog('groq', 'q', {
      fetchImpl: fakeFetch({
        '/openai/v1/models': {
          data: [
            { id: 'openai/gpt-oss-120b', active: true },
            { id: 'openai/gpt-oss-20b', active: false },
            { id: 'llama-3.3-70b-versatile', active: true },
            { id: 'whisper-large-v3', active: true },
            { id: 'meta-llama/llama-guard-4-12b', active: true },
          ],
        },
      }),
    });
    expect(groq.localModels).toEqual([
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (Groq)' },
      { id: 'llama-3.3-70b-versatile', label: 'llama-3.3-70b-versatile' },
    ]);

    const fetchImpl = fakeFetch({
      '/v1/models?limit=1000': {
        data: [{ id: 'claude-haiku-4-5' }, { id: 'claude-haiku-5-5' }],
        has_more: true,
        last_id: 'claude-haiku-5-5',
      },
      '/v1/models?limit=1000&after_id=claude-haiku-5-5': { data: [{ id: 'claude-sonnet-5-5' }] },
    });
    const anthropic = await readVoiceCatalog('anthropic', 'a-key', { fetchImpl });
    expect(anthropic).toEqual({
      localModels: [
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
        { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' },
      ],
    });
    expect(fetchImpl.calls[0]).toContain('"x-api-key":"a-key"');
    expect(fetchImpl.calls[0]).toContain('"anthropic-version"');
  });

  test('Anthropic: a failed read says why', async () => {
    await expect(
      readVoiceCatalog('anthropic', 'bad', {
        fetchImpl: fakeFetch({ '/v1/models': new Response('invalid x-api-key', { status: 401 }) }),
      }),
    ).rejects.toThrow('Anthropic model list failed: HTTP 401 — invalid x-api-key');
  });

  test('a failed read throws with the provider’s reason, never an empty list', async () => {
    const fetchImpl = fakeFetch({ '/v1/models': new Response('bad key', { status: 401 }) });
    await expect(readVoiceCatalog('openai', 'o-key', { fetchImpl })).rejects.toThrow(
      'OpenAI model list failed: HTTP 401 — bad key',
    );
  });
});

describe('VoiceCatalogStore', () => {
  test('reads providers with a key, reports a failure with its reason, and drops one whose key went', async () => {
    const keys: Record<string, string | undefined> = { openai: 'o-key' };
    const onChange = vi.fn();
    const onError = vi.fn();
    const store = new VoiceCatalogStore({
      key: (p) => keys[p],
      onChange,
      onError,
      now: () => 42,
      fetchImpl: fakeFetch({ '/v1/models': { data: [{ id: 'gpt-realtime' }] } }),
    });
    await store.refreshAll();
    expect(store.snapshot()).toEqual({
      openai: {
        models: [{ id: 'gpt-realtime', label: 'gpt-realtime' }],
        speechModels: [],
        localModels: [],
        voices: OPENAI_VOICES.map((v) => ({ id: v, label: v })),
        speechVoices: OPENAI_TTS_VOICES.map((v) => ({ id: v, label: v })),
        at: 42,
      },
    });
    keys['gemini'] = 'g-key';
    await store.refresh('gemini');
    expect(store.entry('gemini')).toMatchObject({
      at: 42,
      error: expect.stringContaining('HTTP 404'),
    });
    expect(onError).toHaveBeenCalledWith(
      'gemini',
      expect.stringContaining('Gemini model list failed'),
    );
    keys['openai'] = undefined;
    await store.refresh('openai');
    expect(store.entry('openai')).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

describe('voiceAgentChoiceRefusal', () => {
  const catalog = {
    at: 1,
    models: [{ id: 'claude-haiku-4-5', label: 'x' }],
    voices: [{ id: 'v1', label: 'x' }],
    speechModels: [{ id: 'eleven_flash_v2_5', label: 'x' }],
  };
  const agent = (setup: object) => ({
    ...DEFAULT_VOICE_AGENT,
    provider: 'elevenlabs' as const,
    setups: {
      ...DEFAULT_VOICE_AGENT.setups,
      elevenlabs: { model: 'claude-haiku-4-5', voice: 'v1', sound: {}, ...setup },
    },
  });

  test('a setup the provider still offers opens', () => {
    expect(voiceAgentChoiceRefusal(agent({}), catalog)).toBeNull();
  });

  test('a model, voice or speech model no longer offered is refused, naming it', () => {
    expect(voiceAgentChoiceRefusal(agent({ model: 'gone' }), catalog)).toBe(
      "The voice agent's model gone is no longer offered by ElevenLabs. Choose another in Settings → Voice calls.",
    );
    expect(voiceAgentChoiceRefusal(agent({ voice: 'v9' }), catalog)).toMatch(/voice v9/);
    expect(
      voiceAgentChoiceRefusal(agent({ sound: { speechModel: 'eleven_v9' } }), catalog),
    ).toMatch(/speech model eleven_v9/);
  });

  test('no model chosen is refused; with no read on this host, the provider decides', () => {
    expect(voiceAgentChoiceRefusal(agent({ model: undefined }), undefined)).toBe(
      'No ElevenLabs model is chosen for the voice agent. Choose one in Settings → Voice calls.',
    );
    expect(voiceAgentChoiceRefusal(agent({ model: 'anything' }), undefined)).toBeNull();
    expect(voiceAgentChoiceRefusal(agent({ model: 'anything' }), { at: 1, error: 'x' })).toBeNull();
  });

  describe('a Local voice agent', () => {
    const local = (id: string, provider: 'openai' | 'anthropic' = 'openai') => ({
      ...DEFAULT_VOICE_AGENT,
      provider: 'local' as const,
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        local: { ...DEFAULT_VOICE_AGENT.setups.local, model: { provider, id } },
      },
    });

    test('a model the provider still lists opens', () => {
      expect(
        voiceAgentChoiceRefusal(local('gpt-6-luna'), {
          at: 1,
          localModels: [{ id: 'gpt-6-luna', label: 'x' }],
        }),
      ).toBeNull();
    });

    test('a model the provider no longer lists is refused, naming it', () => {
      expect(
        voiceAgentChoiceRefusal(local('claude-haiku-5-5', 'anthropic'), { at: 1, localModels: [] }),
      ).toBe(
        "The Local voice agent's model claude-haiku-5-5 is no longer offered by Anthropic. Choose another in Settings → Voice calls.",
      );
    });

    test('a model with no price opens when the provider lists it; with no read on this host, the provider decides', () => {
      expect(
        voiceAgentChoiceRefusal(local('gpt-9-x'), {
          at: 1,
          localModels: [{ id: 'gpt-9-x', label: 'gpt-9-x' }],
        }),
      ).toBeNull();
      expect(voiceAgentChoiceRefusal(local('gpt-5.4-nano'), undefined)).toBeNull();
      expect(voiceAgentChoiceRefusal(local('gpt-5.4-nano'), { at: 1, localModels: [] })).toMatch(
        /gpt-5.4-nano is no longer offered by OpenAI/,
      );
      expect(voiceAgentChoiceRefusal(local('gpt-6-luna'), undefined)).toBeNull();
      expect(voiceAgentChoiceRefusal(local('gpt-6-luna'), { at: 1, error: 'x' })).toBeNull();
    });
  });
});
