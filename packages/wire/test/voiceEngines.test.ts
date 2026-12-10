// voiceEngines.ts — the one description of each voice engine's controls, and
// the setting it validates (spec/07 § The voice agent).

import { describe, expect, test } from 'vitest';
import {
  DEFAULT_CALL_VOICE,
  setupVoice,
  voiceChoices,
  ttsVoiceChoices,
  defaultTtsVoice,
  DEFAULT_VOICE_AGENT,
  VOICE_AGENT_ENGINES,
  VoiceAgentSetting,
  audioTagsFromTone,
  mergeConfig,
  soundConfig,
  soundProblem,
  soundValues,
  toneFor,
  voiceBackendFor,
  voiceCatalogView,
  elevenLabsModelChoices,
  ANTHROPIC_NEEDS_WORKSPACE,
  LOCAL_MODELS,
  localModelGroups,
  addKeyRowText,
  snapshotAlias,
  localModelOf,
  setupVoice,
  hostedAgent,
  localAgent,
} from '../src/audio.js';
import { DEFAULT_SHARED_SETTINGS, SharedSettings } from '../src/events.js';

describe('engine descriptions', () => {
  test('each provider has only its own controls (spec/07 § The voice agent)', () => {
    const keys = (p: keyof typeof VOICE_AGENT_ENGINES) =>
      VOICE_AGENT_ENGINES[p].controls.map((c) => c.label);
    expect(keys('elevenlabs')).toEqual([
      'Speech model',
      'Tone',
      'Expressive mode',
      'Stability',
      'Similarity',
      'Speed',
      'Reply eagerness',
    ]);
    expect(keys('openai')).toEqual(['Tone', 'Speed']);
    expect(keys('gemini')).toEqual(['Tone', 'Match my tone']);
  });

  test("ElevenLabs shows the provider's own defaults: stability 0.5, speed 1, eagerness Normal", () => {
    expect(soundValues(VOICE_AGENT_ENGINES.elevenlabs, {})).toEqual({
      expressiveMode: true,
      stability: 0.5,
      similarity: 0.8,
      speed: 1,
      eagerness: 'normal',
    });
  });

  test('stored values win over defaults', () => {
    expect(soundValues(VOICE_AGENT_ENGINES.openai, { speed: 1.2 })).toEqual({ speed: 1.2 });
  });
});

describe('soundProblem', () => {
  test('refuses an unknown control, a wrong type, and a value out of bounds', () => {
    const el = VOICE_AGENT_ENGINES.elevenlabs;
    expect(soundProblem(el, { stability: 0.4 })).toBeNull();
    expect(soundProblem(el, { pitch: 1 })).toMatch(/no sound control "pitch"/);
    expect(soundProblem(el, { tone: 'x' })).toMatch(/no sound control "tone"/);
    expect(soundProblem(el, { stability: 2 })).toMatch(/Stability.*0–1/);
    expect(soundProblem(el, { expressiveMode: 'yes' })).toMatch(/Expressive mode/);
    expect(soundProblem(el, { eagerness: 'rushed' })).toMatch(/Reply eagerness/);
    expect(soundProblem(VOICE_AGENT_ENGINES.openai, { speed: 0.1 })).toMatch(/0.25–1.5/);
  });

  test('the setting refuses a sound its provider does not describe', () => {
    const bad = {
      ...DEFAULT_VOICE_AGENT,
      setups: { ...DEFAULT_VOICE_AGENT.setups, openai: { sound: { stability: 0.5 } } },
    };
    expect(VoiceAgentSetting.safeParse(bad).success).toBe(false);
    expect(VoiceAgentSetting.safeParse(DEFAULT_VOICE_AGENT).success).toBe(true);
  });
});

describe('soundConfig: the provider fields a sound sets', () => {
  test('ElevenLabs: tts and turn fields, and the tone tags only on a v3 speech model', () => {
    const tone = 'Calm. [slow] when explaining, [laughs] at jokes, [slow] again.';
    const v3 = soundConfig(
      VOICE_AGENT_ENGINES.elevenlabs,
      { speechModel: 'eleven_v3_conversational', eagerness: 'eager' },
      tone,
    );
    // Only what the user set is sent; every other control is the provider's own default.
    expect(v3).toEqual({
      tts: {
        model_id: 'eleven_v3_conversational',
        suggested_audio_tags: [{ tag: 'slow' }, { tag: 'laughs' }],
      },
      turn: { turn_eagerness: 'eager' },
    });
    expect(
      soundConfig(VOICE_AGENT_ENGINES.elevenlabs, { stability: 0.9, speed: 1.1 }, undefined),
    ).toEqual({
      tts: { stability: 0.9, speed: 1.1 },
    });
    const flash = soundConfig(
      VOICE_AGENT_ENGINES.elevenlabs,
      { speechModel: 'eleven_flash_v2_5' },
      tone,
    );
    expect(flash['tts']).not.toHaveProperty('suggested_audio_tags');
    // Nothing set: ElevenLabs' own defaults, so nothing is sent.
    expect(soundConfig(VOICE_AGENT_ENGINES.elevenlabs, {}, tone)).toEqual({});
  });

  test('OpenAI: speed on the audio output', () => {
    expect(soundConfig(VOICE_AGENT_ENGINES.openai, { speed: 1.1 }, 'tone')).toEqual({
      audio: { output: { speed: 1.1 } },
    });
  });

  test('Gemini: affective dialog only when on', () => {
    expect(soundConfig(VOICE_AGENT_ENGINES.gemini, { matchTone: true }, undefined)).toEqual({
      generationConfig: { enableAffectiveDialog: true },
    });
    expect(soundConfig(VOICE_AGENT_ENGINES.gemini, {}, undefined)).toEqual({});
  });
});

describe('helpers', () => {
  test('audioTagsFromTone: each tag once, in order', () => {
    expect(audioTagsFromTone('[a] x [b] y [a] [ ]')).toEqual(['a', 'b']);
    expect(audioTagsFromTone('no tags')).toEqual([]);
  });

  test('toneFor: per voice; blank is none', () => {
    const tones = { 'openai:marin': 'Warm.', 'openai:cedar': '  ' };
    expect(toneFor(tones, 'openai', 'marin')).toBe('Warm.');
    expect(toneFor(tones, 'openai', 'cedar')).toBeUndefined();
    expect(toneFor(tones, 'gemini', 'marin')).toBeUndefined();
    expect(toneFor(tones, 'openai', undefined)).toBeUndefined();
  });

  test('setupVoice: the setup own voice, else the provider named default', () => {
    const agent = (provider: 'gemini' | 'openai' | 'elevenlabs', voice?: string) =>
      ({
        ...DEFAULT_VOICE_AGENT,
        provider,
        setups: {
          ...DEFAULT_VOICE_AGENT.setups,
          [provider]: { ...DEFAULT_VOICE_AGENT.setups[provider], voice },
        },
      }) as VoiceAgentSetting;
    expect(setupVoice(agent('gemini'))).toBe(DEFAULT_CALL_VOICE.gemini);
    expect(setupVoice(agent('openai'))).toBe('marin');
    expect(setupVoice(agent('gemini', 'Kore'))).toBe('Kore');
    expect(setupVoice(agent('elevenlabs'))).toBeUndefined();
  });

  test('voiceChoices marks the default voice', () => {
    const items = [
      { id: 'Puck', label: 'Puck' },
      { id: 'Kore', label: 'Kore' },
    ];
    expect(voiceChoices('gemini', items).map((i) => i.label)).toEqual(['Puck (default)', 'Kore']);
    expect(voiceChoices('elevenlabs', items).map((i) => i.label)).toEqual(['Puck', 'Kore']);
  });

  test('a Local engine with no voice chosen has its first listed voice as the default, marked in Settings', () => {
    const items = [
      { id: 'alloy', label: 'alloy' },
      { id: 'ash', label: 'ash' },
    ];
    expect(defaultTtsVoice(items)?.id).toBe('alloy');
    expect(defaultTtsVoice([])).toBeUndefined();
    expect(ttsVoiceChoices(items).map((i) => i.label)).toEqual(['alloy (default)', 'ash']);
  });

  test('mergeConfig merges objects key by key; extra wins', () => {
    expect(mergeConfig({ tts: { a: 1, b: 2 }, x: [1] }, { tts: { b: 3, c: 4 }, x: [2] })).toEqual({
      tts: { a: 1, b: 3, c: 4 },
      x: [2],
    });
  });
});

describe('voiceBackendFor', () => {
  test('a call and hands-free always run on the voice agent', () => {
    const agent = { ...DEFAULT_VOICE_AGENT, provider: 'openai' as const };
    for (const mode of ['proxy', 'direct'] as const) {
      expect(voiceBackendFor(mode, agent, 'call')).toBe('openai');
      expect(voiceBackendFor(mode, agent, 'hands-free')).toBe('openai');
    }
  });

  test('a voice device follows the call mode: the voice agent, or the chat’s agent with speech on the host', () => {
    const agent = { ...DEFAULT_VOICE_AGENT, provider: 'elevenlabs' as const };
    expect(voiceBackendFor('proxy', agent, 'device')).toBe('elevenlabs');
    expect(voiceBackendFor('direct', agent, 'device')).toBe('local');
  });
});

describe('voiceCatalogView', () => {
  test('an organisation-level Anthropic key with no workspace says to choose one, not the 400', () => {
    const view = voiceCatalogView(
      'anthropic',
      [
        {
          hostName: 'box',
          online: true,
          voiceCatalog: {
            anthropic: {
              at: 1,
              error:
                'Anthropic model list failed: HTTP 400 — must include the anthropic-workspace-id header',
            },
          },
        },
      ],
      { anthropic: true },
    );
    expect(view).toEqual({ state: 'failed', message: ANTHROPIC_NEEDS_WORKSPACE });
  });

  test('ElevenLabs offers calls only the live-stream models, and everything else every listed one', () => {
    const entry = {
      at: 1,
      speechModels: [{ id: 'eleven_flash_v2_5', label: 'Flash v2.5' }],
      unavailableSpeechModels: [
        { id: 'eleven_v4', label: 'Eleven v4', reason: 'unsupported_model' },
      ],
    };
    expect(elevenLabsModelChoices(entry, 'call').map((m) => m.id)).toEqual(['eleven_flash_v2_5']);
    expect(elevenLabsModelChoices(entry, 'speech')).toEqual([
      { id: 'eleven_v4', label: 'Eleven v4' },
      { id: 'eleven_flash_v2_5', label: 'Flash v2.5' },
    ]);
  });

  const ok = { at: 2, models: [{ id: 'm', label: 'M' }] };
  test('the freshest good read, online hosts first', () => {
    const view = voiceCatalogView(
      'gemini',
      [
        { hostName: 'old', online: false, voiceCatalog: { gemini: { ...ok, at: 9 } } },
        { hostName: 'mac', online: true, voiceCatalog: { gemini: { at: 1, error: 'boom' } } },
        { hostName: 'box', online: true, voiceCatalog: { gemini: ok } },
      ],
      { gemini: true },
    );
    expect(view).toEqual({ state: 'ready', entry: ok, hostName: 'box' });
  });

  test('a failure says why; a key with no read is loading; no key anywhere says so', () => {
    expect(
      voiceCatalogView(
        'gemini',
        [{ hostName: 'mac', online: true, voiceCatalog: { gemini: { at: 1, error: 'HTTP 403' } } }],
        { gemini: true },
      ),
    ).toEqual({ state: 'failed', message: 'mac: HTTP 403' });
    expect(
      voiceCatalogView('openai', [{ hostName: 'mac', online: true }], { openai: true }),
    ).toEqual({ state: 'loading' });
    expect(voiceCatalogView('openai', [{ hostName: 'mac', online: true }], {})).toEqual({
      state: 'no-key',
    });
  });
});

describe('shared settings', () => {
  test('the new voice settings have their defaults, and are required', () => {
    expect(DEFAULT_SHARED_SETTINGS).toMatchObject({
      voiceAgent: DEFAULT_VOICE_AGENT,
      voiceTones: {},
      agentsCanCall: true,
      agentCallAutoAnswer: false,
      pauseWhenQuietMinutes: 0,
    });
    const { voiceAgent: _omitted, ...without } = DEFAULT_SHARED_SETTINGS;
    expect(SharedSettings.safeParse(without).success).toBe(false);
  });

  test('pause when quiet takes only the offered minutes', () => {
    expect(
      SharedSettings.safeParse({ ...DEFAULT_SHARED_SETTINGS, pauseWhenQuietMinutes: 7 }).success,
    ).toBe(false);
  });
});

describe('the Local voice agent setting', () => {
  const local = DEFAULT_VOICE_AGENT.setups.local;

  test('is part of the default setup and passes the schema', () => {
    expect(VoiceAgentSetting.parse({ ...DEFAULT_VOICE_AGENT, provider: 'local' }).provider).toBe(
      'local',
    );
  });

  test('keeps its own speech to text, model and text to speech, and refuses anything else', () => {
    const next = {
      ...DEFAULT_VOICE_AGENT,
      provider: 'local',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        local: {
          stt: { engine: 'parakeet' },
          model: { provider: 'gemini', id: 'gemini-3.5-flash-lite' },
          tts: { backend: 'openai', voice: 'marin' },
          sound: {},
        },
      },
    };
    expect(VoiceAgentSetting.safeParse(next).success).toBe(true);
    expect(
      VoiceAgentSetting.safeParse({
        ...next,
        setups: { ...next.setups, local: { ...next.setups.local, stt: { engine: 'deepgram' } } },
      }).success,
    ).toBe(true);
    expect(
      VoiceAgentSetting.safeParse({
        ...next,
        setups: { ...next.setups, local: { ...next.setups.local, stt: { engine: 'assemblyai' } } },
      }).success,
      // An engine a newer build added is read; readiness then says to update.
    ).toBe(true);
    expect(
      VoiceAgentSetting.safeParse({
        ...next,
        setups: { ...next.setups, local: { ...next.setups.local, voice: 'x' } },
      }).success,
    ).toBe(false);
  });

  test('every model offered has a price and is found by its provider and id', () => {
    for (const m of LOCAL_MODELS.filter((x) => x.provider !== 'claude-subscription')) {
      expect(m.usdPerMTok!.input).toBeGreaterThan(0);
      expect(localModelOf({ ...local, model: { provider: m.provider, id: m.id } })).toBe(m);
    }
    expect(localModelOf({ ...local, model: { provider: 'openai', id: 'gpt-nope' } })).toBeNull();
  });

  test('no Gemini model is asked to stop thinking: Gemini 3 refuses `none` as an invalid argument', () => {
    const gemini = LOCAL_MODELS.filter((m) => m.provider === 'gemini');
    expect(gemini.length).toBeGreaterThan(0);
    for (const m of gemini) expect(m.reasoningEffort).not.toBe('none');
  });

  test('the voice is the text to speech engine’s, for tones and the call', () => {
    const agent = {
      ...DEFAULT_VOICE_AGENT,
      provider: 'local' as const,
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        local: { ...local, tts: { backend: 'kokoro' as const, voice: 'af_heart' } },
      },
    };
    expect(setupVoice(agent)).toBe('af_heart');
    expect(setupVoice({ ...agent, provider: 'openai' })).toBe('marin');
  });

  test('a call runs on the cascade, a device follows the call mode: the cascade, or the turn-based tier when calls are direct', () => {
    const agent = { ...DEFAULT_VOICE_AGENT, provider: 'local' as const };
    expect(voiceBackendFor('proxy', agent, 'call')).toBe('cascade');
    expect(voiceBackendFor('proxy', agent, 'hands-free')).toBe('cascade');
    expect(voiceBackendFor('proxy', agent, 'device')).toBe('cascade');
    expect(voiceBackendFor('direct', agent, 'device')).toBe('local');
  });
});

describe('telling a Local voice agent from a hosted one', () => {
  test('exactly one of localAgent and hostedAgent answers for any provider', () => {
    for (const provider of ['gemini', 'openai', 'elevenlabs', 'local'] as const) {
      const agent = { ...DEFAULT_VOICE_AGENT, provider };
      expect((localAgent(agent) === null) !== (hostedAgent(agent) === null)).toBe(true);
    }
    expect(hostedAgent({ ...DEFAULT_VOICE_AGENT, provider: 'openai' })).toEqual({
      provider: 'openai',
      setup: DEFAULT_VOICE_AGENT.setups.openai,
    });
    expect(localAgent({ ...DEFAULT_VOICE_AGENT, provider: 'local' })).toBe(
      DEFAULT_VOICE_AGENT.setups.local,
    );
  });
});

describe('the Claude subscription group of the Thinking model picker', () => {
  const chosen = { provider: 'openai' as const, id: 'gpt-6-luna' };

  test('lists the table’s Claude models under its own heading, with no key or catalog read', () => {
    const { groups } = localModelGroups([], {}, chosen, true);
    const g = groups.find((x) => x.provider === 'claude-subscription')!;
    expect(g.label).toBe('Claude (subscription)');
    expect(g.keyed).toBe(true);
    expect(g.note).toBe('Slower to start');
    expect(g.recommended.map((m) => m.id)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-fable-5-2',
    ]);
  });

  test('is a setup row to Providers when the account holds no Claude sign-in', () => {
    const g = localModelGroups([], {}, chosen, false).groups.find(
      (x) => x.provider === 'claude-subscription',
    )!;
    expect(g.keyed).toBe(false);
    expect(g.setup.page).toBe('providers');
  });

  test('has no price: tokens only', () => {
    for (const m of LOCAL_MODELS.filter((x) => x.provider === 'claude-subscription')) {
      expect(m.usdPerMTok).toBeUndefined();
    }
  });
});

describe('Local models from the providers’ own lists', () => {
  const chosen = { provider: 'openai' as const, id: 'gpt-6-luna' };
  const host = (voiceCatalog: Record<string, unknown>) => [
    { hostName: 'h', online: true, voiceCatalog: voiceCatalog as never },
  ];
  /** Every model of every group, each group by name, as the older flat list gave them. */
  const localModelChoices = (
    hosts: Parameters<typeof localModelGroups>[0],
    keys: Parameters<typeof localModelGroups>[1],
    pick: Parameters<typeof localModelGroups>[2],
  ) => {
    const { groups, notes } = localModelGroups(hosts, keys, pick, true);
    return {
      notes,
      models: groups
        .filter((g) => g.provider !== 'claude-subscription')
        .flatMap((g) =>
          [...g.recommended, ...g.rest].sort((a, b) => a.label.localeCompare(b.label)),
        ),
    };
  };
  const listing = (...ids: string[]) => ({
    at: 1,
    localModels: ids.map((id) => ({ id, label: id })),
  });

  test('offers what each keyed provider’s list holds, grouped by provider and sorted by name', () => {
    const { models, notes } = localModelChoices(
      host({
        anthropic: listing('claude-haiku-5-5', 'claude-sonnet-5-5'),
        groq: listing('openai/gpt-oss-20b'),
        openai: listing('gpt-6-luna'),
      }),
      { anthropic: true, groq: true, openai: true },
      chosen,
    );
    expect(models.map((m) => m.id)).toEqual([
      'gpt-6-luna',
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'openai/gpt-oss-20b',
    ]);
    expect(models.every((m) => m.unavailable === undefined)).toBe(true);
    expect(notes).toEqual([]);
  });

  test('a provider with no key contributes nothing, even if a host read it', () => {
    const { models } = localModelChoices(
      host({ anthropic: listing('claude-haiku-5-5'), openai: listing('gpt-6-luna') }),
      { openai: true },
      chosen,
    );
    expect(models.map((m) => m.id)).toEqual(['gpt-6-luna']);
  });

  test('a list that is loading or failed says so and offers no model', () => {
    const { models, notes } = localModelChoices(
      host({ groq: { at: 1, error: 'Groq model list failed: HTTP 401' } }),
      { anthropic: true, groq: true },
      { provider: 'groq', id: 'openai/gpt-oss-20b' },
    );
    expect(notes).toEqual([
      "Loading Anthropic's models…",
      "Could not read Groq's models: h: Groq model list failed: HTTP 401",
    ]);
    expect(models.map((m) => m.id)).toEqual(['openai/gpt-oss-20b']);
  });

  test('the chosen model stays listed when its key is gone', () => {
    const { models } = localModelChoices([], {}, chosen);
    expect(models.map((m) => [m.id, m.unavailable])).toEqual([['gpt-6-luna', undefined]]);
  });

  test('a chosen model a successful read no longer lists stays selected, marked unavailable with why', () => {
    const stale = { provider: 'openai' as const, id: 'gpt-4-retired' };
    const { models, notes } = localModelChoices(
      host({ openai: listing('gpt-6-luna') }),
      { openai: true },
      stale,
    );
    expect(models.map((m) => [m.id, m.unavailable])).toEqual([
      ['gpt-4-retired', 'OpenAI no longer lists it'],
      ['gpt-6-luna', undefined],
    ]);
    expect(notes).toEqual([
      'Thinking model gpt-4-retired is unavailable, so calls will fail until you choose another: OpenAI no longer lists it',
    ]);
  });

  test('a chosen model the provider lists but refused its test request shows the provider’s reason', () => {
    const closed = { provider: 'gemini' as const, id: 'gemini-2.5-flash' };
    const { models, notes } = localModelChoices(
      host({
        gemini: {
          at: 1,
          localModels: [{ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' }],
          unavailableLocalModels: [
            {
              id: 'gemini-2.5-flash',
              label: 'Gemini 2.5 Flash',
              reason: 'This model is no longer available to new users.',
            },
          ],
        },
      }),
      { gemini: true },
      closed,
    );
    expect(models.find((m) => m.id === 'gemini-2.5-flash')?.unavailable).toBe(
      'This model is no longer available to new users.',
    );
    expect(
      models.some((m) => m.id === 'gemini-3.5-flash-lite' && m.unavailable === undefined),
    ).toBe(true);
    expect(notes).toEqual([
      'Thinking model Gemini 2.5 Flash is unavailable, so calls will fail until you choose another: This model is no longer available to new users.',
    ]);
  });

  test('a model with no price is offered under the provider’s own name', () => {
    const { models } = localModelChoices(
      host({ openai: listing('gpt-6-luna', 'gpt-9-unpriced') }),
      { openai: true },
      chosen,
    );
    expect(models.map((m) => m.id)).toEqual(['gpt-6-luna', 'gpt-9-unpriced']);
    expect(models.map((m) => m.label)).toEqual(['GPT-6 Luna', 'gpt-9-unpriced']);
  });

  test('a dated snapshot collapses into its alias, unless it is the stored choice', () => {
    const list = host({
      openai: listing('gpt-5.4-nano', 'gpt-5.4-nano-2026-03-17', 'gpt-4o', 'gpt-4o-2024-08-06'),
    });
    expect(localModelChoices(list, { openai: true }, chosen).models.map((m) => m.id)).toEqual([
      'gpt-4o',
      'gpt-5.4-nano',
      'gpt-6-luna',
    ]);
    const snap = { provider: 'openai' as const, id: 'gpt-5.4-nano-2026-03-17' };
    expect(
      localModelChoices(list, { openai: true }, snap).models.map((m) => [m.id, m.unavailable]),
    ).toEqual([
      ['gpt-4o', undefined],
      ['gpt-5.4-nano', undefined],
      ['gpt-5.4-nano-2026-03-17', undefined],
    ]);
  });

  test('a snapshot with no alias in the list stays, and a duplicate id shows once', () => {
    const { models } = localModelChoices(
      host({ openai: listing('gpt-6-luna', 'gpt-6-luna', 'gpt-4.1-2025-04-14') }),
      { openai: true },
      chosen,
    );
    expect(models.map((m) => m.id)).toEqual(['gpt-4.1-2025-04-14', 'gpt-6-luna']);
  });

  test('a provider with no key is a group of its own with no models, in provider order', () => {
    const { groups } = localModelGroups(
      host({ openai: listing('gpt-6-luna') }),
      { openai: true },
      chosen,
      false,
    );
    expect(groups.map((g) => [g.provider, g.keyed])).toEqual([
      ['openai', true],
      ['gemini', false],
      ['anthropic', false],
      ['groq', false],
      ['claude-subscription', false],
    ]);
    expect(
      groups
        .filter((g) => !g.keyed && g.provider !== 'claude-subscription')
        .every((g) => g.recommended.length + g.rest.length === 0),
    ).toBe(true);
    expect(addKeyRowText('anthropic')).toBe('Add an Anthropic key in Connected services');
    expect(addKeyRowText('gemini')).toBe('Add a Gemini key in Connected services');
  });

  test('a keyed provider shows its recommended models and keeps the rest behind Show all', () => {
    const { groups } = localModelGroups(
      host({ openai: listing('gpt-6-luna', 'gpt-5.4-nano', 'gpt-4o', 'gpt-4.1-2025-04-14') }),
      { openai: true },
      chosen,
      false,
    );
    const openai = groups.find((g) => g.provider === 'openai')!;
    expect(openai.recommended.map((m) => m.id)).toEqual(['gpt-5.4-nano', 'gpt-6-luna']);
    expect(openai.rest.map((m) => m.id)).toEqual(['gpt-4.1-2025-04-14', 'gpt-4o']);
  });

  test('the chosen model is always among the recommended, even when the table does not name it', () => {
    const pick = { provider: 'openai' as const, id: 'gpt-4o' };
    const { groups } = localModelGroups(
      host({ openai: listing('gpt-6-luna', 'gpt-4o') }),
      { openai: true },
      pick,
      false,
    );
    expect(groups[0]!.recommended.map((m) => m.id)).toContain('gpt-4o');
  });

  test('snapshotAlias reads the three date shapes and nothing else', () => {
    expect(snapshotAlias('gpt-5.4-nano-2026-03-17')).toBe('gpt-5.4-nano');
    expect(snapshotAlias('claude-sonnet-4-5-20250929')).toBe('claude-sonnet-4-5');
    expect(snapshotAlias('antigravity-preview-05-2026')).toBe('antigravity-preview');
    expect(snapshotAlias('gpt-5.4-nano')).toBeNull();
    expect(snapshotAlias('gemini-2.5-flash')).toBeNull();
  });

  test('every model in the price table has a price', () => {
    for (const m of LOCAL_MODELS.filter((x) => x.provider !== 'claude-subscription')) {
      expect(m.usdPerMTok!.input).toBeGreaterThan(0);
      expect(m.usdPerMTok!.output).toBeGreaterThan(0);
      expect(m.usdPerMTok!.cachedInput).toBeLessThanOrEqual(m.usdPerMTok!.input);
    }
    expect(new Set(LOCAL_MODELS.map((m) => m.provider))).toEqual(
      new Set(['openai', 'gemini', 'anthropic', 'groq', 'claude-subscription']),
    );
    expect(new Set(LOCAL_MODELS.map((m) => `${m.provider}/${m.id}`)).size).toBe(
      LOCAL_MODELS.length,
    );
  });

  test('the current Claude models are offered, not the 4.5 generation', () => {
    const claude = LOCAL_MODELS.filter((m) => m.provider === 'anthropic').map((m) => m.id);
    expect(claude).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
  });
});
