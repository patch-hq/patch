// Settings → Voice calls with the chat’s agent (spec/07 § Direct calls, spec/14 §
// Voice): one setup for every device, On device or a cloud engine at each
// step, checked against the device Settings is open on.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react';
import type { SpeechEngineReport } from '@patch/wire/direct-call';
import { reportHost } from './presenceHelpers.js';
import {
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
  requirePreferences,
} from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout, split, ws } from './layoutFixtures.js';
import {
  makeFetch,
  preferencesServer,
  fakeWs,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

const MAC: SpeechEngineReport = {
  stt: [
    { engine: 'parakeet', where: 'device', models: ['parakeet-tdt-0.6b-v3'] },
    { engine: 'groq', where: 'cloud', models: ['whisper-large-v3-turbo'] },
  ],
  tts: [
    {
      engine: 'kokoro',
      where: 'device',
      models: ['kokoro-82m'],
      voices: ['af_heart', 'bm_george'],
    },
    {
      engine: 'elevenlabs',
      where: 'cloud',
      models: ['eleven_flash_v2_5'],
      voices: ['v-rachel'],
      voiceNames: { 'v-rachel': 'Rachel - Calm' },
    },
  ],
};

const DEVICES = [
  {
    surfaceId: 'mac-1',
    surfaceKind: 'desktop',
    label: 'MacBook Pro',
    issuedAt: 1,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: true,
    speechEngines: MAC,
  },
  {
    surfaceId: 'linux-1',
    surfaceKind: 'web',
    label: 'Linux laptop',
    issuedAt: 2,
    status: 'offline',
    lastHeartbeat: Date.now() - 3_600_000,
    isCurrent: false,
    speechEngines: { stt: [], tts: [] },
  },
  {
    surfaceId: 'mac-2',
    surfaceKind: 'desktop',
    label: 'Work Mac',
    issuedAt: 4,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: false,
    speechEngines: MAC,
  },
  {
    surfaceId: 'web-2',
    surfaceKind: 'web',
    label: 'Browser',
    issuedAt: 5,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: false,
    speechEngines: { stt: [MAC.stt[1]], tts: [MAC.tts[1]] },
  },
  {
    surfaceId: 'old-1',
    surfaceKind: 'web',
    label: 'Old browser',
    issuedAt: 3,
    status: 'offline',
    lastHeartbeat: null,
    isCurrent: false,
  },
];

const CLOUD = {
  stt: { engine: 'groq' as const, model: 'whisper-large-v3-turbo' },
  tts: { engine: 'elevenlabs' as const, model: 'eleven_flash_v2_5', voice: 'v-rachel' },
};

/** `current`: the device Settings is open on. */
function setup(saved?: unknown, current = 'mac-1', engines?: SpeechEngineReport) {
  usePreferencesStore.setState({
    preferences: { ...requirePreferences(), callMode: 'direct', directCall: saved as never },
  });
  const server = preferencesServer(() => ({ ...requirePreferences() }));
  const devices = DEVICES.map((d) => ({
    ...d,
    isCurrent: d.surfaceId === current,
    ...(engines !== undefined && d.surfaceId === current ? { speechEngines: engines } : {}),
  }));
  vi.stubGlobal('fetch', makeFetch({ devices }, server.handler));
  return server;
}

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Direct calls', () => {
  it('one setup, nothing chosen until picked: On device or each cloud engine with a key', async () => {
    setup();
    renderSettings('/settings/voice');
    const stt = await screen.findByTestId('direct-stt');
    expect(
      within(stt)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['On device', 'Groq Whisper']);
    expect(screen.getByTestId('direct-stt-device')).toHaveAttribute('aria-pressed', 'false');
    // Speech to text, the agent and text to speech all show from the start, nothing chosen.
    const titles = [...screen.getByTestId('settings-voice').querySelectorAll('.set-row-title')].map(
      (t) => (t.firstElementChild ?? t).textContent,
    );
    const expected = [
      'Call with',
      'Speech to text',
      'Agent',
      'Text to speech',
      'How the agent answers on a call',
      'Pause when quiet for',
      'Call sounds',
    ];
    expect([...new Set(titles.filter((t) => expected.includes(t ?? '')))]).toEqual(expected);
    expect(screen.getByTestId('direct-tts-device')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('direct-agent')).toHaveTextContent("The chat's own agent");
    // No list of devices: the setting is the account's.
    expect(screen.queryByTestId('direct-mac-2-row')).toBeNull();
  });

  it('offers the host’s own speech engines, each with its one model and the voices read', async () => {
    const report: SpeechEngineReport = {
      stt: MAC.stt,
      tts: [
        ...MAC.tts,
        { engine: 'cartesia', where: 'cloud', models: ['sonic-3.6'], voices: ['c-1', 'c-2'] },
        { engine: 'gemini', where: 'cloud', models: ['gemini-3.8-flash-tts'], voices: [] },
      ],
    };
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    usePreferencesStore.setState({
      preferences: {
        ...requirePreferences(),
        callMode: 'direct',
        directCall: {
          stt: { engine: 'groq', model: 'whisper-large-v3-turbo' },
          tts: { engine: 'cartesia', model: 'sonic-3.6', voice: 'c-1' },
        } as never,
      },
    });
    vi.stubGlobal(
      'fetch',
      makeFetch({ devices: [{ ...DEVICES[0]!, speechEngines: report }] }, server.handler),
    );
    renderSettings('/settings/voice');
    const tts = await screen.findByTestId('direct-tts');
    expect(
      within(tts)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['On device', 'ElevenLabs', 'Cartesia Sonic', 'Gemini']);
    expect(screen.getByTestId('direct-tts-cartesia')).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(screen.getByTestId('direct-tts-model')).getByRole('option', { name: 'sonic-3.6' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('direct-voice'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['c-1', 'c-2']);
  });

  it('Agent names the model of the chat open beside Settings', async () => {
    setup();
    useChatStore.setState({ chats: { c1: { model: 'claude-opus-5-5' } as never } });
    useLayoutStore
      .getState()
      .load(
        layout(
          split('s', 'row', group('g1'), group('g2')),
          'g2',
          ws('g1', [chat('c1')]),
          ws('g2', [{ kind: 'newChat', draft: 'd' }]),
        ),
      );
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-agent')).toHaveTextContent(
      "The chat's own agent · Opus 5.5",
    );
    useChatStore.setState({ chats: {} });
  });

  it('On device needs no model or voice', async () => {
    setup({ stt: { engine: 'device' }, tts: { engine: 'device' } });
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-tts')).toBeInTheDocument();
    expect(screen.getByTestId('direct-stt-device')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('direct-stt-model')).toBeNull();
    expect(screen.queryByTestId('direct-voice')).toBeNull();
  });

  it('On device in the desktop app offers the Kokoro download until it is installed', async () => {
    let installed = false;
    const download = vi.fn(async () => {
      installed = true;
    });
    (window as unknown as { patch: unknown }).patch = {
      localTts: {
        status: async () => ({
          installed,
          missing: [],
          downloadBytes: 90_000_000,
          voices: [],
          model: 'kokoro-82m',
        }),
        download,
      },
    };
    try {
      setup({ stt: { engine: 'device' }, tts: { engine: 'device' } });
      renderSettings('/settings/voice');
      fireEvent.click(await screen.findByTestId('direct-tts-local-download'));
      await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByTestId('direct-tts-local-row')).toBeNull());
    } finally {
      delete (window as unknown as { patch?: unknown }).patch;
    }
  });

  it('a browser shows no Kokoro download', async () => {
    setup({ stt: { engine: 'device' }, tts: { engine: 'device' } });
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-tts')).toBeInTheDocument();
    expect(screen.queryByTestId('direct-tts-local-row')).toBeNull();
  });

  it('each pick is written to the one setup', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('direct-stt-device'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.writes[0]).toEqual({ directCall: { stt: { engine: 'device' } } });
  });

  it('thresholds and timings are listed with the call setup, at their defaults until one is picked', async () => {
    setup();
    renderSettings('/settings/voice');
    const page = await screen.findByTestId('settings-voice');
    expect(await screen.findByTestId('direct-vad-threshold')).toBeInTheDocument();
    const titles = [...page.querySelectorAll('.set-row-title')].map((t) => t.textContent);
    const tuning = [
      'Speech sensitivity threshold',
      'Shortest speech that counts',
      'Finished-speaking threshold',
      'No-speech confidence',
      'Word confidence',
      'Speech needed to interrupt',
      'Speech ends below the threshold by',
      'Pause before checking',
      'Wait before replying',
    ];
    expect(titles.filter((t) => tuning.includes(t ?? ''))).toEqual(tuning);
  });

  it('speech detection: Pipecat’s defaults show until picked, and each pick is written', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const slider = await screen.findByTestId('direct-vad-threshold');
    expect(slider).toHaveValue('0.7');
    expect(screen.getByTestId('direct-vad-min-speech')).toHaveValue('200');
    fireEvent.change(slider, { target: { value: '0.65' } });
    expect(server.writes).toHaveLength(0);
    fireEvent.keyDown(slider, { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallVadThreshold: 0.65 }));
    fireEvent.change(screen.getByTestId('direct-vad-min-speech'), { target: { value: '400' } });
    fireEvent.keyDown(screen.getByTestId('direct-vad-min-speech'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallMinSpeechMs: 400 }));
    expect(screen.getByTestId('direct-interrupt')).toHaveValue('200');
    fireEvent.change(screen.getByTestId('direct-interrupt'), { target: { value: '0' } });
    fireEvent.keyDown(screen.getByTestId('direct-interrupt'), { key: 'Enter' });
    await waitFor(() =>
      expect(server.writes).toContainEqual({ directCallInterruptMinSpeechMs: 0 }),
    );
    fireEvent.change(screen.getByTestId('direct-interrupt'), { target: { value: '600' } });
    fireEvent.keyDown(screen.getByTestId('direct-interrupt'), { key: 'Enter' });
    await waitFor(() =>
      expect(server.writes).toContainEqual({ directCallInterruptMinSpeechMs: 600 }),
    );
    expect(screen.getByTestId('direct-turn-end')).toHaveValue('3000');
    fireEvent.change(screen.getByTestId('direct-turn-end'), { target: { value: '45000' } });
    fireEvent.keyDown(screen.getByTestId('direct-turn-end'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallTurnEndQuietMs: 45000 }));
    expect(screen.getByTestId('direct-pause')).toHaveValue('200');
    fireEvent.change(screen.getByTestId('direct-pause'), { target: { value: '5000' } });
    fireEvent.keyDown(screen.getByTestId('direct-pause'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallPauseMs: 5000 }));
    fireEvent.change(screen.getByTestId('direct-pause'), { target: { value: '-1' } });
    fireEvent.keyDown(screen.getByTestId('direct-pause'), { key: 'Enter' });
    expect(server.writes).not.toContainEqual({ directCallPauseMs: -1 });
    fireEvent.click(screen.getByTestId('direct-turn-end-enabled'));
    await waitFor(() =>
      expect(server.writes).toContainEqual({ directCallTurnEndQuietEnabled: false }),
    );
    expect(screen.queryByTestId('direct-turn-end')).toBeNull();
    const band = screen.getByTestId('direct-end-band');
    expect(band).toHaveValue('0.15');
    fireEvent.change(band, { target: { value: '0.25' } });
    fireEvent.keyDown(band, { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallEndBand: 0.25 }));
  });

  it('Deepgram Flux: offered with a key, ends turns itself, and its three settings sit at Deepgram’s defaults', async () => {
    const server = setup(
      {
        stt: { engine: 'deepgram-flux', model: 'flux-general-en' },
        tts: { engine: 'elevenlabs', model: 'eleven_flash_v2_5', voice: 'v-rachel' },
      },
      'mac-1',
      {
        stt: [
          ...MAC.stt,
          {
            engine: 'deepgram-flux',
            where: 'cloud',
            models: ['flux-general-en', 'flux-general-multi'],
          },
        ],
        tts: MAC.tts,
      },
    );
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-stt-deepgram-flux')).toHaveTextContent(
      'Deepgram Flux',
    );
    const eot = await screen.findByTestId('flux-eot-threshold');
    expect(eot).toHaveValue('0.7');
    expect(screen.getByTestId('flux-eot-timeout')).toHaveValue('5000');
    expect(screen.queryByTestId('flux-eager-threshold')).toBeNull();
    // Smart Turn's pause and the quiet timer do not apply to Flux.
    expect(screen.queryByTestId('direct-pause')).toBeNull();
    expect(screen.queryByTestId('direct-turn-end')).toBeNull();
    fireEvent.change(eot, { target: { value: '0.85' } });
    fireEvent.keyDown(eot, { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallFluxEotThreshold: 0.85 }));
    fireEvent.change(screen.getByTestId('flux-eot-timeout'), { target: { value: '9000' } });
    fireEvent.keyDown(screen.getByTestId('flux-eot-timeout'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallFluxEotTimeoutMs: 9000 }));
    fireEvent.click(screen.getByTestId('flux-eager-enabled'));
    await waitFor(() =>
      expect(server.writes).toContainEqual({ directCallFluxEagerEotThreshold: 0.5 }),
    );
  });

  it('finished-speaking threshold: Smart Turn’s 0.5 shows until set, and any value in range is written', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const slider = await screen.findByTestId('direct-turn-complete');
    expect(slider).toHaveValue('0.5');
    fireEvent.change(slider, { target: { value: '0.63' } });
    expect(server.writes).toHaveLength(0);
    fireEvent.keyDown(slider, { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ directCallTurnComplete: 0.63 }));
  });

  it('no-speech confidence: Whisper’s 0.6 shows until picked, and a pick is written', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('stt-no-speech')).toHaveValue('0.6');
    fireEvent.change(screen.getByTestId('stt-no-speech'), { target: { value: '0.4' } });
    fireEvent.keyDown(screen.getByTestId('stt-no-speech'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ sttNoSpeechThreshold: 0.4 }));
  });

  it('word confidence: Whisper’s -1 shows until picked, and a pick is written', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('stt-logprob')).toHaveValue('-1');
    fireEvent.change(screen.getByTestId('stt-logprob'), { target: { value: '-0.8' } });
    fireEvent.keyDown(screen.getByTestId('stt-logprob'), { key: 'Enter' });
    await waitFor(() => expect(server.writes).toContainEqual({ sttLogprobThreshold: -0.8 }));
  });

  it('a cloud engine: its model, voice and sound — ElevenLabs shows tone, stability, similarity, style and speed', async () => {
    setup(CLOUD);
    renderSettings('/settings/voice');
    const voice = (await screen.findByTestId('direct-voice')) as HTMLSelectElement;
    expect(voice.value).toBe('v-rachel');
    expect(voice.selectedOptions[0]).toHaveTextContent('Rachel - Calm');
    // How it sounds is folded until opened.
    expect(screen.queryByTestId('direct-tone')).toBeNull();
    fireEvent.click(screen.getByTestId('direct-sound-toggle'));
    for (const c of ['tone', 'stability', 'similarity', 'style', 'speed']) {
      expect(screen.getByTestId(`direct-${c}`)).toBeInTheDocument();
    }
  });

  it('a setup this device cannot run says why', async () => {
    setup({ stt: { engine: 'device' }, tts: { engine: 'device' } }, 'web-2');
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-problem')).toHaveTextContent(
      /this device's own speech to text, and none is installed here/,
    );
  });

  it('a cloud engine’s models are the provider’s list: a failed read says why, with Refresh', async () => {
    setup({ stt: { engine: 'groq', model: 'whisper-large-v3-turbo' } });
    reportHost('d1', {
      hostName: 'box',
      voiceKeys: { gemini: false, openai: false, groq: true },
      voiceCatalog: { groq: { error: 'Groq model list failed: HTTP 401', at: 1 } },
    });
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-stt-model-status')).toHaveTextContent(
      "Could not read Groq's models: box: Groq model list failed: HTTP 401",
    );
    expect(screen.getByTestId('direct-stt-model-refresh')).toBeInTheDocument();
  });

  describe('DeepInfra: every model it lists, with its price', () => {
    const KOKORO = 'hexgrad/Kokoro-82M';
    const FREE = 'XiaomiMiMo/MiMo-V2.5-tts';
    const report: SpeechEngineReport = {
      stt: [
        ...MAC.stt,
        { engine: 'deepinfra', where: 'cloud', models: ['openai/whisper-large-v3-turbo'] },
      ],
      tts: [
        ...MAC.tts,
        {
          engine: 'deepinfra',
          where: 'cloud',
          models: [KOKORO, FREE],
          voices: ['default', 'mine'],
          voicesByModel: { [KOKORO]: ['af_heart', 'bm_george'], [FREE]: ['default', 'mine'] },
          voiceNames: { mine: 'My voice' },
        },
      ],
    };
    const catalog = (at: number) => ({
      deepinfra: {
        at,
        speechModels: [
          { id: KOKORO, label: KOKORO },
          { id: FREE, label: FREE },
        ],
        transcriptionModels: [
          { id: 'openai/whisper-large-v3-turbo', label: 'openai/whisper-large-v3-turbo' },
        ],
        modelPrices: {
          [KOKORO]: { per: 'character' as const, usd: 0.99 / 1_000_000 },
          [FREE]: { per: 'character' as const, usd: 0 },
          'openai/whisper-large-v3-turbo': { per: 'second' as const, usd: 0.0000033 },
        },
      },
    });
    const open = async (saved: unknown, at = Date.now()) => {
      const server = setup(saved, 'mac-1', report);
      reportHost('d1', {
        hostName: 'box',
        voiceKeys: { deepinfra: true },
        voiceCatalog: catalog(at),
      });
      renderSettings('/settings/voice');
      return server;
    };

    it('names each model with what it costs, and a free model as Free', async () => {
      await open({
        stt: { engine: 'deepinfra', model: 'openai/whisper-large-v3-turbo' },
        tts: { engine: 'deepinfra', model: KOKORO, voice: 'af_heart' },
      });
      const tts = await screen.findByTestId('direct-tts-model');
      expect(
        within(tts)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual([`${KOKORO} · $0.99 per 1M characters`, `${FREE} · Free`]);
      expect(
        within(screen.getByTestId('direct-stt-model'))
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['openai/whisper-large-v3-turbo · $0.0002 per minute']);
    });

    it('offers the voices of the chosen model, and keeps a voice only while the model speaks it', async () => {
      const server = await open({
        stt: { engine: 'device' },
        tts: { engine: 'deepinfra', model: KOKORO, voice: 'af_heart' },
      });
      const voices = await screen.findByTestId('direct-voice');
      expect(
        within(voices)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['af_heart', 'bm_george']);
      fireEvent.change(screen.getByTestId('direct-tts-model'), { target: { value: FREE } });
      await waitFor(() =>
        expect(server.writes.at(-1)).toMatchObject({
          directCall: { tts: { engine: 'deepinfra', model: FREE } },
        }),
      );
      expect(server.writes.at(-1)).not.toHaveProperty('directCall.tts.voice');
    });

    it('asks the hosts to read the list again when it was read over a day ago, and not when it is fresh', async () => {
      const stale = fakeWs();
      await open(
        { stt: { engine: 'device' }, tts: { engine: 'deepinfra', model: KOKORO } },
        Date.now() - 2 * 24 * 60 * 60 * 1000,
      );
      await screen.findByTestId('direct-tts-model');
      await waitFor(() =>
        expect(stale.sent).toContainEqual({
          type: 'host.voice_catalog_refresh',
          hostId: 'd1',
          provider: 'deepinfra',
        }),
      );
      cleanup();
      resetSettingsState();
      const fresh = fakeWs();
      await open({ stt: { engine: 'device' }, tts: { engine: 'deepinfra', model: KOKORO } });
      await screen.findByTestId('direct-tts-model');
      expect(fresh.sent).toEqual([]);
    });
  });

  it('a device that never reported says so instead of offering anything', async () => {
    setup(undefined, 'old-1');
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('direct-unreported')).toHaveTextContent(
      'This device has not reported its speech engines yet.',
    );
  });
});
