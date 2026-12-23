// voiceCatalog.ts — each voice provider's models and voices, read from its own
// API with this host's key (spec/07 § The voice agent, § Direct calls).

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
/** A chat model's stream that answers one word, as the call's model test reads it. */
const answers = (): Response =>
  new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

/** The chat endpoints a Local model's test request is sent to: each answers unless a test routes it. */
const CHAT_PATHS = [
  '/v1/chat/completions',
  '/v1beta/openai/chat/completions',
  '/openai/v1/chat/completions',
];

function fakeFetch(routes: Record<string, unknown>): CatalogFetch & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    calls.push(`${u.pathname}${u.search} ${JSON.stringify(init.headers)}`);
    const route = routes[`${u.pathname}${u.search}`] ?? routes[u.pathname];
    if (typeof route === 'function') return (route as (init: RequestInit) => Response)(init);
    if (route === undefined && CHAT_PATHS.includes(u.pathname)) return answers();
    if (route === undefined && u.pathname === '/v1/messages') {
      return new Response(
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n',
      );
    }
    const body = route;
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

describe('readVoiceCatalog', () => {
  test('Gemini: only Live models, every page, with the documented voices', async () => {
    const fetchImpl = fakeFetch({
      '/v1beta/models?pageSize=1000': {
        models: [
          {
            name: 'models/gemini-3.1-flash-live-preview',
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
      { id: 'models/gemini-3.1-flash-live-preview', label: 'Live B' },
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
          { id: 'gpt-4o-transcribe' },
          { id: 'gpt-4o-mini-transcribe' },
          { id: 'whisper-1' },
        ],
      },
    });
    const read = await readVoiceCatalog('openai', 'o-key', { fetchImpl });
    expect(read.models?.map((m) => m.id)).toEqual(['gpt-realtime-2.1', 'gpt-realtime-2.1-mini']);
    expect(read.voices?.map((v) => v.id)).toEqual([...OPENAI_VOICES]);
    expect(read.speechModels?.map((m) => m.id)).toEqual(['gpt-4o-mini-tts', 'tts-1']);
    expect(read.speechVoices?.map((v) => v.id)).toEqual([...OPENAI_TTS_VOICES]);
    expect(read.transcriptionModels?.map((m) => m.id)).toEqual([
      'gpt-4o-mini-transcribe',
      'gpt-4o-transcribe',
      'whisper-1',
    ]);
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
        { model_id: 'eleven_flash_v2_5', name: 'Eleven Flash v2.5', can_do_text_to_speech: true },
        { model_id: 'eleven_sts', name: 'STS', can_do_text_to_speech: false },
      ],
    });
    const probed: string[][] = [];
    const read = await readVoiceCatalog('elevenlabs', 'e-key', {
      fetchImpl,
      speechStreamProbe: async (key, model, voice) => {
        probed.push([key, model, voice]);
        return model === 'eleven_v3_conversational'
          ? "Model 'eleven_v3_conversational' is not supported on the text-to-speech websocket endpoint."
          : null;
      },
    });
    expect(read.models).toEqual([{ id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' }]);
    expect(read.voices).toEqual([
      { id: 'v1', label: 'Mine (designed)' },
      { id: 'v2', label: 'Zed' },
    ]);
    // Only a model the live speech stream a call uses accepts is offered; each is tried on
    // a voice from the list, and nothing is spoken, so the check costs nothing.
    expect(probed).toEqual([
      ['e-key', 'eleven_v3_conversational', 'v1'],
      ['e-key', 'eleven_flash_v2_5', 'v1'],
    ]);
    expect(read.speechModels).toEqual([{ id: 'eleven_flash_v2_5', label: 'Eleven Flash v2.5' }]);
    expect(read.unavailableSpeechModels).toEqual([
      {
        id: 'eleven_v3_conversational',
        label: 'Eleven v3 conversational',
        reason:
          "Model 'eleven_v3_conversational' is not supported on the text-to-speech websocket endpoint.",
      },
    ]);
    // ElevenLabs' API lists no speech to text models: Scribe's documented one.
    expect(read.transcriptionModels).toEqual([{ id: 'scribe_v2', label: 'scribe_v2' }]);
  });

  test('ElevenLabs: a stream check that cannot be made fails the read, never a shorter list', async () => {
    const fetchImpl = fakeFetch({
      '/v1/convai/llm/list': { llms: [] },
      '/v2/voices?page_size=100': {
        voices: [{ voice_id: 'v1', name: 'A', category: 'premade' }],
        has_more: false,
      },
      '/v1/models': [{ model_id: 'eleven_flash_v2_5', name: 'Flash', can_do_text_to_speech: true }],
    });
    await expect(
      readVoiceCatalog('elevenlabs', 'e-key', {
        fetchImpl,
        speechStreamProbe: async () => {
          throw new Error('ElevenLabs speech stream check failed: timed out');
        },
      }),
    ).rejects.toThrow('timed out');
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
      unavailableLocalModels: [],
    });
    expect(fetchImpl.calls[0]).toContain('"x-api-key":"a-key"');
    expect(fetchImpl.calls[0]).toContain('"anthropic-version"');
  });

  test('Anthropic: an organisation-level key names its workspace on every request', async () => {
    const fetchImpl = fakeFetch({
      '/v1/models?limit=1000': { data: [{ id: 'claude-haiku-5-5' }] },
    });
    await readVoiceCatalog('anthropic', 'a-key', {
      fetchImpl,
      anthropicWorkspaceId: 'wrkspc_01ab',
    });
    // The model list, then the probe of each model.
    expect(fetchImpl.calls.length).toBeGreaterThan(1);
    for (const call of fetchImpl.calls) {
      expect(call).toContain('"anthropic-workspace-id":"wrkspc_01ab"');
    }
  });

  test('Anthropic: a failed read says why', async () => {
    await expect(
      readVoiceCatalog('anthropic', 'bad', {
        fetchImpl: fakeFetch({ '/v1/models': new Response('invalid x-api-key', { status: 401 }) }),
      }),
    ).rejects.toThrow('Anthropic: the key was refused');
  });

  test('a failed read throws with the provider’s reason, never an empty list', async () => {
    const fetchImpl = fakeFetch({ '/v1/models': new Response('bad key', { status: 401 }) });
    await expect(readVoiceCatalog('openai', 'o-key', { fetchImpl })).rejects.toThrow(
      'OpenAI: the key was refused',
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
        transcriptionModels: [],
        localModels: [],
        unavailableLocalModels: [],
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
      expect.stringContaining('Gemini: refused the request (HTTP 404)'),
    );
    keys['openai'] = undefined;
    await store.refresh('openai');
    expect(store.entry('openai')).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

describe('VoiceCatalogStore, a key the server will not hand over', () => {
  test('is reported as that provider’s error, not thrown', async () => {
    const onError = vi.fn();
    const store = new VoiceCatalogStore({
      key: () => ({
        has: () => true,
        read: () => Promise.reject(new Error('The host is shutting down')),
      }),
      onChange: vi.fn(),
      onError,
      now: () => 42,
    });
    await store.refresh('gemini');
    expect(store.entry('gemini')).toEqual({ error: 'The host is shutting down', at: 42 });
    expect(onError).toHaveBeenCalledWith('gemini', 'The host is shutting down');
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

    test('a model the provider no longer lists is refused, naming the setting and the model', () => {
      expect(
        voiceAgentChoiceRefusal(local('claude-haiku-5-5', 'anthropic'), { at: 1, localModels: [] }),
      ).toBe(
        'The saved Thinking model, Claude Haiku 5.5, is unavailable: Anthropic no longer lists it. Choose another in Settings → Voice calls → Thinking model.',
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
        /GPT-5.4 Nano, is unavailable: OpenAI no longer lists it/,
      );
      expect(voiceAgentChoiceRefusal(local('gpt-6-luna'), undefined)).toBeNull();
      expect(voiceAgentChoiceRefusal(local('gpt-6-luna'), { at: 1, error: 'x' })).toBeNull();
    });
  });
});

describe('the Local models a call can use are the ones that answer a test request', () => {
  const refuse = (status: number, message: string) => (): Response =>
    Response.json([{ error: { code: status, message, status: 'X' } }], { status });
  const textModels = (...ids: string[]) => ({
    models: ids.map((id) => ({
      name: `models/${id}`,
      displayName: id,
      supportedGenerationMethods: ['generateContent'],
    })),
  });

  test('a model the provider closed, or gave this plan none of, is set apart with its reason; a busy one stays', async () => {
    const asked: string[] = [];
    const read = await readVoiceCatalog('gemini', 'g', {
      fetchImpl: fakeFetch({
        '/v1beta/models?pageSize=1000': textModels(
          'gemini-2.5-flash',
          'gemini-4-carbon',
          'gemini-3.8-flash',
          'gemini-3.5-flash-lite',
        ),
        '/v1beta/openai/chat/completions': (init: RequestInit) => {
          const body = JSON.parse(String(init.body)) as {
            model: string;
            reasoning_effort?: string;
          };
          asked.push(`${body.model}:${body.reasoning_effort ?? '-'}`);
          if (body.model === 'gemini-2.5-flash') {
            return refuse(
              404,
              'This model models/gemini-2.5-flash is no longer available to new users.',
            )();
          }
          if (body.model === 'gemini-4-carbon') {
            return refuse(
              429,
              'You exceeded your current quota, please check your plan and billing details.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-carbon',
            )();
          }
          if (body.model === 'gemini-3.8-flash') {
            return refuse(503, 'This model is currently experiencing high demand.')();
          }
          return answers();
        },
      }),
    });
    expect(read.localModels?.map((m) => m.id).sort()).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
    ]);
    expect(read.unavailableLocalModels).toEqual([
      {
        id: 'gemini-2.5-flash',
        label: 'gemini-2.5-flash',
        reason: 'This model models/gemini-2.5-flash is no longer available to new users.',
      },
      {
        id: 'gemini-4-carbon',
        label: 'gemini-4-carbon',
        reason:
          "This account's plan includes none of it. You exceeded your current quota, please check your plan and billing details.",
      },
    ]);
    // The test request is the call's own: a priced model is asked at its reasoning effort.
    expect(asked).toContain('gemini-3.5-flash-lite:minimal');
  });

  test('the account out of credits says nothing about a model: every model stays', async () => {
    const read = await readVoiceCatalog('openai', 'o', {
      fetchImpl: fakeFetch({
        '/v1/models': { data: [{ id: 'gpt-6-luna' }, { id: 'gpt-5.4-nano' }] },
        '/v1/chat/completions': () =>
          Response.json(
            { error: { message: 'You have no credits remaining.', code: 'insufficient_quota' } },
            { status: 429 },
          ),
      }),
    });
    expect(read.localModels?.map((m) => m.id).sort()).toEqual(['gpt-5.4-nano', 'gpt-6-luna']);
    expect(read.unavailableLocalModels).toEqual([]);
  });

  test('a model that answers with its reasoning as text is set apart: a call would read it aloud', async () => {
    const read = await readVoiceCatalog('gemini', 'g', {
      fetchImpl: fakeFetch({
        '/v1beta/models?pageSize=1000': textModels('gemma-4-31b-it'),
        // The tag split across pieces of the stream, as Gemma sends it.
        '/v1beta/openai/chat/completions': () =>
          new Response(
            'data: {"choices":[{"delta":{"content":"<"}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"thou"}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"ght>The user"}}]}\n\n',
          ),
      }),
    });
    expect(read.localModels).toEqual([]);
    expect(read.unavailableLocalModels?.[0]?.reason).toMatch(/reasoning as text/);
  });

  test('a saved model whose test was refused is refused at the call with the provider’s reason', () => {
    const agent = {
      ...DEFAULT_VOICE_AGENT,
      provider: 'local' as const,
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        local: {
          ...DEFAULT_VOICE_AGENT.setups.local,
          model: { provider: 'gemini' as const, id: 'gemini-2.5-flash' },
        },
      },
    };
    expect(
      voiceAgentChoiceRefusal(agent, {
        at: 1,
        localModels: [],
        unavailableLocalModels: [
          {
            id: 'gemini-2.5-flash',
            label: 'Gemini 2.5 Flash',
            reason: 'This model is no longer available to new users',
          },
        ],
      }),
    ).toBe(
      'The saved Thinking model, Gemini 2.5 Flash, is unavailable: This model is no longer available to new users. Choose another in Settings → Voice calls → Thinking model.',
    );
  });
});
