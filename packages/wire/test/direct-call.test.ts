import { describe, expect, it } from 'vitest';
import { TtsBackendId, type HostTtsVoices } from '../src/tts.js';
import {
  changeDirectCall,
  directCallSteps,
  kokoroVoiceLabel,
  cloudSpeechEnginesFromHosts,
  CLOUD_TTS_ENGINES,
  DirectTtsEngine,
  DIRECT_TTS_ENGINES,
  HOST_TTS_MODEL,
  TTS_ENGINE_LABEL,
  mergeSpeechEngines,
  directCallSummary,
  DirectCallSetup,
  NO_SPEECH_ENGINE,
  NOT_SET_UP,
  resolveDirectCall,
  completeSentencesEnd,
  speakablePieces,
  speakablePiecesAt,
  type SpeechEngineReport,
} from '../src/direct-call.js';

const desktop: SpeechEngineReport = {
  stt: [
    { engine: 'groq', where: 'cloud', models: ['whisper-large-v3-turbo'] },
    { engine: 'parakeet', where: 'device', models: ['parakeet-tdt-0.6b-v3'] },
  ],
  tts: [
    { engine: 'elevenlabs', where: 'cloud', models: ['eleven_flash_v2_5'], voices: ['v1', 'v2'] },
    { engine: 'kokoro', where: 'device', models: ['kokoro-82m'], voices: ['af_heart'] },
  ],
};

const phone: SpeechEngineReport = {
  stt: [
    { engine: 'android', where: 'device', models: ['on-device'] },
    { engine: 'groq', where: 'cloud', models: ['whisper-large-v3-turbo'] },
  ],
  tts: [
    { engine: 'android', where: 'device', models: ['default'], voices: ['en-gb-x-1'] },
    { engine: 'elevenlabs', where: 'cloud', models: ['eleven_flash_v2_5'], voices: ['v1', 'v2'] },
  ],
};
const browser: SpeechEngineReport = { stt: [desktop.stt[0]!], tts: [desktop.tts[0]!] };
const CLOUD = {
  stt: { engine: 'groq' as const, model: 'whisper-large-v3-turbo' },
  tts: { engine: 'elevenlabs' as const, model: 'eleven_flash_v2_5', voice: 'v2' },
};
const ON_DEVICE = { stt: { engine: 'device' as const }, tts: { engine: 'device' as const } };

describe('resolveDirectCall', () => {
  it('a device with no engine for a step has No speech engine', () => {
    expect(resolveDirectCall({ stt: [], tts: [] }, CLOUD, {})).toEqual({
      ok: false,
      reason: NO_SPEECH_ENGINE,
      settings: false,
    });
  });

  it('nothing picked: nothing is chosen for the user, and the fix is in Settings', () => {
    for (const setup of [undefined, { stt: CLOUD.stt }]) {
      expect(resolveDirectCall(desktop, setup, {})).toEqual({
        ok: false,
        reason: NOT_SET_UP,
        settings: true,
      });
    }
    // A cloud step with its model or voice still to pick is not finished either.
    expect(
      resolveDirectCall(desktop, { stt: { engine: 'groq' }, tts: CLOUD.tts }, {}),
    ).toMatchObject({ ok: false, reason: NOT_SET_UP });
  });

  it('one cloud setup runs the same on every device', () => {
    for (const report of [desktop, phone, browser]) {
      const r = resolveDirectCall(report, CLOUD, {});
      expect(r.ok && directCallSummary(r.call)).toBe('Groq Whisper · ElevenLabs voice');
    }
  });

  it('On device runs each device’s own engine, model and voice', () => {
    const mac = resolveDirectCall(desktop, ON_DEVICE, {});
    expect(mac.ok && mac.call.stt).toEqual({
      engine: 'parakeet',
      where: 'device',
      model: 'parakeet-tdt-0.6b-v3',
    });
    expect(mac.ok && mac.call.tts).toMatchObject({ engine: 'kokoro', voice: 'af_heart' });
    const p = resolveDirectCall(phone, ON_DEVICE, {});
    expect(p.ok && directCallSummary(p.call)).toBe('Android · Android voice');
    // Mixed: hear on device, speak in the cloud.
    const m = resolveDirectCall(phone, { stt: { engine: 'device' }, tts: CLOUD.tts }, {});
    expect(m.ok && directCallSummary(m.call)).toBe('Android · ElevenLabs voice');
  });

  it('On device on a device with none of its own is refused with the fix, never swapped', () => {
    const r = resolveDirectCall(browser, ON_DEVICE, {});
    expect(r).toEqual({
      ok: false,
      reason: expect.stringMatching(
        /hear you with this device's own speech to text, and none is installed here\. This device can use Groq Whisper\./,
      ),
      settings: true,
    });
  });

  it('a desktop without its own voice names the voices it can use instead', () => {
    const r = resolveDirectCall(browser, { stt: CLOUD.stt, tts: { engine: 'device' } }, {});
    expect(!r.ok && r.reason).toBe(
      "Direct calls are set to speak with this device's own voice, and none is installed here. This device can use ElevenLabs. Change it in Settings → Voice calls → Direct calls.",
    );
  });

  it('a cloud engine no host has a key for is refused, naming it', () => {
    const r = resolveDirectCall({ stt: desktop.stt, tts: [desktop.tts[1]!] }, CLOUD, {});
    expect(!r.ok && r.reason).toMatch(
      /speak with ElevenLabs, and no host has a key for it\. This device can use Kokoro\./,
    );
  });

  it('runs the saved setup: the engine’s controls, stored or default, and the voice’s tone', () => {
    const r = resolveDirectCall(
      desktop,
      { stt: CLOUD.stt, tts: { ...CLOUD.tts, sound: { stability: 0.5 } } },
      { 'elevenlabs:v2': 'calm', 'elevenlabs:v1': 'brisk' },
    );
    expect(r.ok && r.call.tts).toEqual({
      engine: 'elevenlabs',
      where: 'cloud',
      model: 'eleven_flash_v2_5',
      voice: 'v2',
      sound: { stability: 0.5, similarity: 0.8, style: 0, speed: 0.95, tone: 'calm' },
    });
    // A model or voice the provider no longer lists is refused, naming it.
    const gone = resolveDirectCall(
      desktop,
      { stt: { engine: 'groq', model: 'whisper-old' }, tts: CLOUD.tts },
      {},
    );
    expect(!gone.ok && gone.reason).toMatch(/no longer has the model whisper-old/);
  });

  it('a stored setup must fit: sound to its engine, nothing extra on device', () => {
    expect(
      DirectCallSetup.safeParse({
        stt: { engine: 'groq' },
        tts: { engine: 'openai', sound: { stability: 0.2 } },
      }).success,
    ).toBe(false);
    expect(
      DirectCallSetup.safeParse({
        stt: { engine: 'groq' },
        tts: { engine: 'openai', sound: { speed: 2 } },
      }).success,
    ).toBe(true);
    expect(
      DirectCallSetup.safeParse({
        stt: { engine: 'device' },
        tts: { engine: 'device', voice: 'x' },
      }).success,
    ).toBe(false);
    // A device engine by name is not a choice: On device is.
    expect(
      DirectCallSetup.safeParse({ stt: { engine: 'parakeet' }, tts: { engine: 'device' } }).success,
    ).toBe(false);
  });

  it('a cloud voice engine with no voice listed is refused', () => {
    const r = resolveDirectCall(
      {
        stt: desktop.stt,
        tts: [{ engine: 'elevenlabs', where: 'cloud', models: ['m'], voices: [] }],
      },
      { stt: CLOUD.stt, tts: { engine: 'elevenlabs', model: 'm' } },
      {},
    );
    expect(!r.ok && r.reason).toMatch(/ElevenLabs has no voice/);
  });
});

describe('speakablePieces', () => {
  it('drops code and markdown marks and joins short sentences', () => {
    expect(
      speakablePieces(
        '## Done\n\nI fixed **the bug** in `main.ts`. See [the PR](https://x/1).\n\n```ts\nconst x = 1;\n```\nOk.',
      ),
    ).toEqual(['Done. I fixed the bug in main.ts. See the PR. Ok.']);
  });
  it('splits a long reply at sentence ends', () => {
    const a = 'This is the first sentence and it is long enough to stand alone.';
    const b = 'This is the second sentence which also stands on its own.';
    expect(speakablePieces(`${a} ${b}`)).toEqual([a, b]);
  });
  it('says where each piece starts in the reply, skipping what is not read', () => {
    const reply =
      '- First item is a sentence long enough to stand alone.\n\n```\ncode\n```\n| a | b |\n| - | - |\nThen a closing sentence that is long enough.';
    const pieces = speakablePiecesAt(reply);
    expect(pieces.map((p) => p.text)).toEqual([
      'First item is a sentence long enough to stand alone.',
      'Then a closing sentence that is long enough.',
    ]);
    expect(pieces.map((p) => reply.slice(p.start, p.start + 5))).toEqual(['- Fir', 'Then ']);
  });
  it('an empty reply has nothing to say', () => {
    expect(speakablePieces('```\ncode\n```')).toEqual([]);
  });
});

describe('cloudSpeechEnginesFromHosts', () => {
  const item = (id: string) => ({ id, label: id });
  const catalog = {
    groq: { transcriptionModels: [item('whisper-large-v3-turbo')], at: 2 },
    elevenlabs: {
      voices: [item('v1'), item('v2')],
      speechModels: [item('eleven_flash_v2_5')],
      transcriptionModels: [item('scribe_v2')],
      at: 2,
    },
    openai: { speechModels: [item('tts-1')], speechVoices: [item('coral')], at: 2 },
  };

  it('offers each engine the account holds a key for, with the lists its provider returned', () => {
    const r = cloudSpeechEnginesFromHosts(
      [
        { hostName: 'a', online: true },
        { hostName: 'b', online: true, voiceCatalog: catalog },
      ],
      { groq: false, openai: true, elevenlabs: true },
    );
    expect(r.stt).toEqual([{ engine: 'elevenlabs', where: 'cloud', models: ['scribe_v2'] }]);
    expect(r.tts).toEqual([
      {
        engine: 'elevenlabs',
        where: 'cloud',
        models: ['eleven_flash_v2_5'],
        voices: ['v1', 'v2'],
        voiceNames: {},
      },
      { engine: 'openai', where: 'cloud', models: ['tts-1'], voices: ['coral'], voiceNames: {} },
    ]);
    const merged = mergeSpeechEngines(
      { stt: [{ engine: 'parakeet', where: 'device', models: ['p'] }], tts: [] },
      r,
    );
    expect(merged.stt.map((e) => e.engine)).toEqual(['parakeet', 'elevenlabs']);
  });

  it('offers OpenAI speech to text with the transcription models OpenAI lists', () => {
    const r = cloudSpeechEnginesFromHosts(
      [
        {
          hostName: 'a',
          online: true,
          voiceCatalog: {
            openai: {
              speechModels: [item('tts-1')],
              transcriptionModels: [item('gpt-4o-transcribe'), item('whisper-1')],
              at: 2,
            },
          },
        },
      ],
      { openai: true },
    );
    expect(r.stt).toEqual([
      { engine: 'openai', where: 'cloud', models: ['gpt-4o-transcribe', 'whisper-1'] },
    ]);
  });

  it('does not offer OpenAI speech to text from a host that predates it (no transcription list)', () => {
    const r = cloudSpeechEnginesFromHosts(
      [{ hostName: 'old', online: true, voiceCatalog: { openai: catalog.openai } }],
      { openai: true },
    );
    expect(r.stt).toEqual([]);
    expect(r.tts.map((e) => e.engine)).toEqual(['openai']);
  });

  it('ElevenLabs Scribe is offered on the same key that offers ElevenLabs speech', () => {
    const r = cloudSpeechEnginesFromHosts(
      [{ hostName: 'a', online: true, voiceCatalog: { elevenlabs: catalog.elevenlabs } }],
      { elevenlabs: true },
    );
    expect(r.stt.map((e) => e.engine)).toEqual(['elevenlabs']);
    expect(r.tts.map((e) => e.engine)).toEqual(['elevenlabs']);
    // Even before any host has read the lists, the engine is offered and says why it has no models.
    const unread = cloudSpeechEnginesFromHosts([{ hostName: 'a', online: true }], {
      elevenlabs: true,
    });
    expect(unread.stt.map((e) => e.engine)).toEqual(['elevenlabs']);
  });

  it('a list that failed or was never read is empty and says why — never a built-in list', () => {
    const r = cloudSpeechEnginesFromHosts(
      [{ hostName: 'box', online: true, voiceCatalog: { groq: { error: 'HTTP 401', at: 1 } } }],
      { groq: true, openai: true },
    );
    expect(r.stt).toEqual([
      {
        engine: 'groq',
        where: 'cloud',
        models: [],
        listProblem: 'the model list could not be read (box: HTTP 401)',
      },
      {
        engine: 'openai',
        where: 'cloud',
        models: [],
        listProblem: 'the model list has not been read yet',
      },
    ]);
    expect(r.tts[0]).toMatchObject({
      engine: 'openai',
      models: [],
      voices: [],
      listProblem: 'the model list has not been read yet',
    });
  });

  it('a setup on an engine whose list could not be read is refused with why', () => {
    const report = {
      stt: [
        {
          engine: 'groq' as const,
          where: 'cloud' as const,
          models: [],
          listProblem: 'the model list could not be read (box: HTTP 401)',
        },
      ],
      tts: [{ engine: 'kokoro' as const, where: 'device' as const, models: ['k'], voices: ['af'] }],
    };
    const setup = { stt: CLOUD.stt, tts: { engine: 'device' as const } };
    expect(resolveDirectCall(report, setup, {})).toEqual({
      ok: false,
      reason: 'Groq Whisper: the model list could not be read (box: HTTP 401).',
      settings: true,
    });
    // Settings shows the list's own line at the step, so the setup's problem is not repeated.
    expect(directCallSteps(report, setup, {}).problem).toBeUndefined();
  });
});

describe('Settings steps (directCallSteps / changeDirectCall)', () => {
  it('offers On device and every cloud engine with a key; nothing is chosen until picked', () => {
    const s = directCallSteps(desktop, undefined, {});
    expect(s.stt.options).toEqual([
      { engine: 'device', label: 'On device', where: 'device' },
      { engine: 'groq', label: 'Groq Whisper', where: 'cloud' },
    ]);
    expect(s.tts.options.map((o) => o.engine)).toEqual(['device', 'elevenlabs']);
    expect(s.stt.engine).toBeUndefined();
    expect(s.tts.engine).toBeUndefined();
    expect(s.summary).toBe('Set up');
    expect(s.problem).toBeUndefined();
  });

  it('says what this device runs, or why it cannot', () => {
    expect(directCallSteps(phone, ON_DEVICE, {}).summary).toBe('Android · Android voice');
    const b = directCallSteps(browser, ON_DEVICE, {});
    expect(b.summary).toBe('Set up');
    expect(b.problem).toMatch(/own speech to text, and none is installed here/);
  });

  it('a cloud step offers its provider’s models and voices; On device offers none', () => {
    const s = directCallSteps(desktop, CLOUD, {});
    expect(s.sttModel.options).toEqual(['whisper-large-v3-turbo']);
    expect(s.voice.options).toEqual(['v1', 'v2']);
    const d = directCallSteps(desktop, ON_DEVICE, {});
    expect(d.sttModel.options).toEqual([]);
    expect(d.voice.options).toEqual([]);
  });

  it('a changed engine starts its own model, voice and sound over and keeps the other step', () => {
    const setup = { stt: CLOUD.stt, tts: { ...CLOUD.tts, sound: { stability: 0.4 } } };
    const s = directCallSteps(desktop, setup, {});
    expect(changeDirectCall(s, { step: 'tts', engine: 'device' })).toEqual({
      stt: setup.stt,
      tts: { engine: 'device' },
    });
    expect(changeDirectCall(s, { step: 'stt', engine: 'device' })).toEqual({
      stt: { engine: 'device' },
      tts: setup.tts,
    });
    expect(changeDirectCall(s, { step: 'sttModel', model: 'whisper-large-v3' })).toEqual({
      stt: { engine: 'groq', model: 'whisper-large-v3' },
      tts: setup.tts,
    });
    expect(changeDirectCall(s, { step: 'voice', voice: 'v1' }).tts).toEqual({
      ...setup.tts,
      voice: 'v1',
    });
    expect(changeDirectCall(s, { step: 'sound', sound: { speed: 1.1 } }).tts?.sound).toEqual({
      speed: 1.1,
    });
  });
});

describe('kokoroVoiceLabel', () => {
  it('names a voice from Kokoro’s id convention, and leaves any other id as it is', () => {
    expect(kokoroVoiceLabel('af_heart')).toBe('Heart (American F)');
    expect(kokoroVoiceLabel('bm_george')).toBe('George (British M)');
    expect(kokoroVoiceLabel('custom-voice')).toBe('custom-voice');
  });
});

describe('completeSentencesEnd', () => {
  it('ends at the last whole sentence or line, never mid-sentence', () => {
    expect(completeSentencesEnd('One sentence. Two sent')).toBe('One sentence. '.length);
    expect(completeSentencesEnd('No end yet')).toBe(0);
    expect(completeSentencesEnd('Ends here.')).toBe(0);
    expect(completeSentencesEnd('A heading\nNext')).toBe('A heading\n'.length);
  });
  it('treats a list number as a marker and waits for an open code fence', () => {
    expect(completeSentencesEnd('Plan:\n1. Wake')).toBe('Plan:\n'.length);
    expect(completeSentencesEnd('Look. ```ts\nx. y. z')).toBe('Look. '.length);
    expect(completeSentencesEnd('Look. ```ts\nx\n``` Done. More')).toBe(
      'Look. ```ts\nx\n``` Done. '.length,
    );
  });
});

describe('every host speech engine is a direct-call engine', () => {
  it('offers every TtsBackendId (Kokoro as the on-device one) with a label and controls', () => {
    const cloud = TtsBackendId.options.filter((id) => id !== 'kokoro');
    expect([...CLOUD_TTS_ENGINES].sort()).toEqual([...cloud].sort());
    for (const id of DirectTtsEngine.options) {
      expect(TTS_ENGINE_LABEL[id]).toBeTruthy();
      expect(DIRECT_TTS_ENGINES[id].id).toBe(id);
    }
    expect(Object.keys(HOST_TTS_MODEL).sort()).toEqual(
      cloud.filter((id) => id !== 'elevenlabs' && id !== 'openai' && id !== 'deepinfra').sort(),
    );
  });

  const voice = (id: string) => ({ id, name: id });
  const host = (ttsVoices: HostTtsVoices) => ({ hostName: 'h', online: true, ttsVoices });

  it('offers a host engine when its provider key is held, with the voices the host read', () => {
    const r = cloudSpeechEnginesFromHosts(
      [host({ cartesia: { voices: [voice('c1')] }, 'google-chirp3': { voices: [voice('g1')] } })],
      { cartesia: true, googlecloud: true, deepinfra: false },
    );
    expect(r.tts).toEqual([
      { engine: 'cartesia', where: 'cloud', models: ['sonic-3.6'], voices: ['c1'], voiceNames: {} },
      {
        engine: 'google-neural2',
        where: 'cloud',
        models: ['Neural2'],
        voices: [],
        voiceNames: {},
        listProblem: 'the voice list has not been read yet',
      },
      {
        engine: 'google-chirp3',
        where: 'cloud',
        models: ['Chirp3-HD'],
        voices: ['g1'],
        voiceNames: {},
      },
    ]);
  });

  const deepinfraCatalog = {
    hostName: 'h',
    online: true,
    voiceCatalog: {
      deepinfra: {
        at: 1,
        speechModels: [
          { id: 'hexgrad/Kokoro-82M', label: 'hexgrad/Kokoro-82M' },
          { id: 'ResembleAI/chatterbox-turbo', label: 'ResembleAI/chatterbox-turbo' },
          { id: 'Qwen/Qwen3-TTS', label: 'Qwen/Qwen3-TTS' },
        ],
        transcriptionModels: [{ id: 'openai/whisper-large-v3', label: 'openai/whisper-large-v3' }],
      },
    },
    ttsVoices: {
      deepinfra: {
        voices: [
          { id: 'default', name: 'Default voice' },
          { id: 'v1', name: 'My voice', category: 'cloned' },
        ],
      },
    },
  };

  it('DeepInfra offers every model it lists: a known one its own voices, any other the default and cloned ones', () => {
    const r = cloudSpeechEnginesFromHosts([deepinfraCatalog], { deepinfra: true });
    const di = r.tts.find((e) => e.engine === 'deepinfra')!;
    expect(di.models).toEqual([
      'hexgrad/Kokoro-82M',
      'ResembleAI/chatterbox-turbo',
      'Qwen/Qwen3-TTS',
    ]);
    expect(di.voicesByModel!['hexgrad/Kokoro-82M']).toContain('af_heart');
    expect(di.voicesByModel!['hexgrad/Kokoro-82M']).not.toContain('v1');
    expect(di.voicesByModel!['Qwen/Qwen3-TTS']).toEqual(['default', 'v1']);
    expect(di.voicesByModel!['ResembleAI/chatterbox-turbo']).toEqual(['default', 'v1']);
    expect(di.voiceNames).toEqual({ v1: 'My voice' });
    expect(di.listProblem).toBeUndefined();
    expect(r.stt.find((e) => e.engine === 'deepinfra')).toMatchObject({
      models: ['openai/whisper-large-v3'],
    });
  });

  it('DeepInfra says why when its model list was not read; none without a key', () => {
    const keyed = cloudSpeechEnginesFromHosts([], { deepinfra: true });
    expect(keyed.tts.map((e) => e.engine)).toEqual(['deepinfra']);
    expect(keyed.tts[0]).toMatchObject({
      models: [],
      listProblem: 'the model list has not been read yet',
    });
    expect(cloudSpeechEnginesFromHosts([], {}).tts).toEqual([]);
  });

  it('a voice list that was never read, or failed, is empty and says why', () => {
    const r = cloudSpeechEnginesFromHosts([host({ gemini: { error: 'HTTP 403' } })], {
      gemini: true,
      deepgram: true,
    });
    const by = Object.fromEntries(r.tts.map((e) => [e.engine, e]));
    expect(by['gemini']).toMatchObject({
      voices: [],
      listProblem: expect.stringContaining('HTTP 403'),
    });
    expect(by['deepgram']).toMatchObject({
      voices: [],
      listProblem: expect.stringContaining('not been read'),
    });
  });

  it('resolves a saved Gemini setup to its one model and the chosen voice', () => {
    const report: SpeechEngineReport = {
      stt: desktop.stt,
      tts: [
        { engine: 'gemini', where: 'cloud', models: ['gemini-3.8-flash-tts'], voices: ['Kore'] },
      ],
    };
    const setup = DirectCallSetup.parse({
      stt: { engine: 'groq', model: 'whisper-large-v3-turbo' },
      tts: { engine: 'gemini', model: 'gemini-3.8-flash-tts', voice: 'Kore' },
    });
    const r = resolveDirectCall(report, setup, {});
    expect(r).toMatchObject({ ok: true, call: { tts: { engine: 'gemini', voice: 'Kore' } } });
  });

  it('a setup with sound controls on a host engine is refused: it has none', () => {
    expect(
      DirectCallSetup.safeParse({
        stt: { engine: 'groq' },
        tts: { engine: 'cartesia', sound: { speed: 1.2 } },
      }).success,
    ).toBe(false);
  });
});

describe('Deepgram speech to text for a direct call', () => {
  it('is offered once the account holds a Deepgram key: nova-3 for clips, and Flux, which streams', () => {
    const r = cloudSpeechEnginesFromHosts([], { deepgram: true });
    expect(r.stt).toEqual([
      { engine: 'deepgram', where: 'cloud', models: ['nova-3'] },
      {
        engine: 'deepgram-flux',
        where: 'cloud',
        models: ['flux-general-en', 'flux-general-multi'],
      },
    ]);
    expect(cloudSpeechEnginesFromHosts([], {}).stt).toEqual([]);
  });
});
