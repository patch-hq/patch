// Settings → Voice calls (spec/14 § Voice, spec/07 § The voice agent): the
// voice agent revealed one choice at a time, its sound drawn from the engine
// description, the lists read by a host, Agents calling you and Calls.
// Everything that is not the call itself folds into a row that opens.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent, within } from '@testing-library/react';
import type { WireEvent } from '@patch/wire';
import type { VoiceCatalog } from '@patch/wire/audio';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { setActiveWs, type PatchWs } from '../api/ws.js';
import { reportHost, setAccountKeys } from './presenceHelpers.js';
import {
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

const CATALOG: VoiceCatalog = {
  gemini: {
    at: 1,
    models: [
      {
        id: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
        label: 'Gemini 2.5 Flash Native Audio',
      },
      { id: 'models/gemini-3.8-live', label: 'Gemini 3.8 Live' },
    ],
    voices: [
      { id: 'Puck', label: 'Puck' },
      { id: 'Kore', label: 'Kore' },
    ],
    localModels: [{ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' }],
  },
  openai: { at: 1, localModels: [{ id: 'gpt-6-luna', label: 'GPT-6 Luna' }] },
  anthropic: {
    at: 1,
    localModels: [
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    ],
  },
  groq: { at: 1, localModels: [{ id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (Groq)' }] },
  elevenlabs: {
    at: 1,
    models: [{ id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' }],
    voices: [{ id: 'v-rachel', label: 'Rachel' }],
    speechModels: [
      { id: 'eleven_v3_conversational', label: 'Eleven v3 conversational' },
      { id: 'eleven_flash_v2_5', label: 'Flash v2.5' },
    ],
  },
};

function fakeWs(): WireEvent[] {
  const sent: WireEvent[] = [];
  const push = (e: WireEvent): number => sent.push(e);
  setActiveWs({ send: push, safeSend: push } as unknown as PatchWs);
  usePresenceStore.setState({ connection: 'connected' });
  return sent;
}

function setup() {
  const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
  vi.stubGlobal('fetch', makeFetch({}, server.handler));
  return server;
}

const agentWrite = (w: Record<string, unknown>) =>
  w.voiceAgent as { provider: string; setups: Record<string, Record<string, unknown>> };

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
  reportHost('d1', {
    hostName: 'hetzner',
    voiceKeys: { gemini: true, openai: false, groq: false, elevenlabs: true },
    voiceCatalog: CATALOG,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

const modelValues = (picker: HTMLElement): string[] =>
  [...(picker as HTMLSelectElement).options].map((o) => o.value);

describe('Voice agent', () => {
  it('provider writes only the provider', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const pills = await screen.findByTestId('voice-agent-provider');
    expect(
      within(pills)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Local', 'Gemini', 'OpenAI', 'ElevenLabs']);
    expect(screen.getByTestId('voice-provider')).toHaveTextContent('Voice agent');
    fireEvent.click(screen.getByTestId('voice-agent-provider-elevenlabs'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(agentWrite(server.writes[0]!).provider).toBe('elevenlabs');
    expect(server.writes[0]!.voiceConfig).toBeUndefined();
  });

  it('Local shows its own speech to text, model and text to speech, and writes only setups.local', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-agent-provider-local'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(agentWrite(server.writes[0]!).provider).toBe('local');
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    // No provider model or voice lists: Local's own rows instead.
    expect(await screen.findByTestId('voice-local-stt')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-agent-model')).toBeNull();
    fireEvent.click(screen.getByTestId('voice-local-stt-parakeet'));
    await waitFor(() => expect(server.writes).toHaveLength(2));
    expect(agentWrite(server.writes[1]!).setups.local).toMatchObject({
      stt: { engine: 'parakeet' },
      model: { provider: 'openai', id: 'gpt-6-luna' },
      tts: { backend: 'kokoro' },
    });
    fireEvent.change(screen.getByTestId('voice-local-model'), {
      target: { value: 'gemini:gemini-3.5-flash-lite' },
    });
    await waitFor(() => expect(server.writes).toHaveLength(3));
    expect(agentWrite(server.writes[2]!).setups.local).toMatchObject({
      model: { provider: 'gemini', id: 'gemini-3.5-flash-lite' },
    });
  });

  it('Local offers the models of each provider the account holds a key for, Anthropic and Groq included', async () => {
    const server = setup();
    setAccountKeys({ openai: true, anthropic: true, groq: true });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    renderSettings('/settings/voice');
    const picker = await screen.findByTestId('voice-local-model');
    expect(modelValues(picker)).toEqual(
      expect.arrayContaining([
        'anthropic:claude-haiku-5-5',
        'anthropic:claude-sonnet-5-5',
        'groq:openai/gpt-oss-20b',
      ]),
    );
    // No Gemini key on the account: no Gemini model to pick.
    expect(modelValues(picker).some((v) => v.startsWith('gemini:'))).toBe(false);
    expect(screen.queryByTestId('voice-local-model-key')).toBeNull();
    fireEvent.change(picker, { target: { value: 'anthropic:claude-haiku-5-5' } });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(agentWrite(server.writes[0]!).setups.local).toMatchObject({
      model: { provider: 'anthropic', id: 'claude-haiku-5-5' },
    });
  });

  it('Local groups the models by provider, one optgroup each', async () => {
    setup();
    setAccountKeys({ openai: true, anthropic: true, groq: true });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    renderSettings('/settings/voice');
    const picker = await screen.findByTestId('voice-local-model');
    const groups = Array.from(picker.querySelectorAll('optgroup'));
    expect(groups.map((g) => g.label)).toEqual(['OpenAI', 'Anthropic', 'Groq']);
    expect(picker.querySelectorAll(':scope > option')).toHaveLength(0);
    expect(Array.from(groups[1]!.querySelectorAll('option')).map((o) => o.value)).toEqual(
      expect.arrayContaining(['anthropic:claude-haiku-5-5']),
    );
  });

  it('Local names the account key its chosen model needs when it is gone', async () => {
    setup();
    setAccountKeys({ openai: false, anthropic: true });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    renderSettings('/settings/voice');
    // The chosen OpenAI model stays listed, marked as needing its key.
    expect(modelValues(await screen.findByTestId('voice-local-model'))).toContain(
      'openai:gpt-6-luna',
    );
    expect(screen.getByTestId('voice-local-model-key')).toHaveTextContent('Needs an OpenAI key.');
  });

  it('Local says why a provider’s models are missing, and offers none of that provider’s', async () => {
    setup();
    setAccountKeys({ openai: true, anthropic: true });
    reportHost('d1', {
      hostName: 'hetzner',
      voiceKeys: { openai: true, anthropic: true },
      voiceCatalog: {
        ...CATALOG,
        anthropic: { at: 2, error: 'Anthropic model list failed: HTTP 401' },
      },
    });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('voice-local-model-status')).toHaveTextContent(
      "Could not read Anthropic's models: hetzner: Anthropic model list failed: HTTP 401",
    );
    const values = modelValues(screen.getByTestId('voice-local-model'));
    expect(values).toContain('openai:gpt-6-luna');
    expect(values.some((v) => v.startsWith('anthropic:'))).toBe(false);
  });

  it('Local with a text to speech engine and no voice chosen shows that engine’s first voice as "<voice> (default)"', async () => {
    setup();
    reportHost('d1', {
      hostName: 'hetzner',
      voiceCatalog: CATALOG,
      ttsVoices: {
        openai: {
          voices: [
            { id: 'alloy', name: 'alloy' },
            { id: 'ash', name: 'ash' },
          ],
        },
      },
    });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          ...s.preferences.voiceAgent,
          provider: 'local',
          setups: {
            ...s.preferences.voiceAgent.setups,
            local: { ...s.preferences.voiceAgent.setups.local, tts: { backend: 'openai' } },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    const picker = (await screen.findByTestId('voice-local-voice')) as HTMLSelectElement;
    expect(picker.selectedOptions[0]).toHaveTextContent('alloy (default)');
    expect([...picker.options].map((o) => o.textContent)).toEqual(['alloy (default)', 'ash']);
  });

  it('Local offers every model the provider’s own list holds, priced or not', async () => {
    setup();
    setAccountKeys({ openai: true, anthropic: true });
    reportHost('d1', {
      hostName: 'hetzner',
      voiceKeys: { openai: true, anthropic: true },
      voiceCatalog: {
        ...CATALOG,
        anthropic: {
          at: 2,
          localModels: [
            { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
            { id: 'claude-future-9', label: 'claude-future-9' },
          ],
        },
      },
    });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'local' },
      },
    }));
    renderSettings('/settings/voice');
    const picker = await screen.findByTestId('voice-local-model');
    const values = modelValues(picker);
    expect(values).toContain('anthropic:claude-haiku-5-5');
    expect(values).toContain('anthropic:claude-future-9');
    expect(values).not.toContain('anthropic:claude-sonnet-5-5');
  });

  it('Local keeps a stored model its provider no longer lists selected, marked no longer offered', async () => {
    setup();
    setAccountKeys({ openai: true });
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          ...s.preferences.voiceAgent,
          provider: 'local',
          setups: {
            ...s.preferences.voiceAgent.setups,
            local: {
              ...s.preferences.voiceAgent.setups.local,
              model: { provider: 'openai', id: 'gpt-4-retired' },
            },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    const picker = (await screen.findByTestId('voice-local-model')) as HTMLSelectElement;
    expect(picker.value).toBe('openai:gpt-4-retired');
    expect(picker.selectedOptions[0]!.textContent).toBe('gpt-4-retired (no longer offered)');
  });

  it('lists the models a host read, and reveals Voice then How it sounds', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const models = (await screen.findByTestId('voice-agent-model')) as HTMLSelectElement;
    expect([...models.options].map((o) => o.textContent)).toEqual([
      'Gemini 2.5 Flash Native Audio',
      'Gemini 3.8 Live',
    ]);
    // A good list says nothing about itself.
    expect(screen.queryByTestId('voice-agent-model-status')).toBeNull();
    // The default setup names no Gemini voice, so the voice in use is the default one, shown by name.
    const voice = screen.getByTestId('voice-agent-voice') as HTMLSelectElement;
    expect(voice.value).toBe('Puck');
    expect(voice.selectedOptions[0]!.textContent).toBe('Puck (default)');
    expect(screen.queryByText('Choose a voice')).toBeNull();
    fireEvent.change(voice, { target: { value: 'Kore' } });
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(agentWrite(server.writes[0]!).setups.gemini!.voice).toBe('Kore');
    expect(await screen.findByTestId('voice-agent-sound')).toHaveTextContent('How it sounds');
    // It is folded until opened.
    expect(screen.queryByTestId('voice-agent-tone')).toBeNull();
    fireEvent.click(screen.getByTestId('voice-agent-sound-toggle'));
    expect(screen.getByTestId('voice-agent-tone')).toBeInTheDocument();
    expect(screen.getByTestId('voice-agent-matchTone')).toBeInTheDocument();
    // Only Gemini's own controls.
    expect(screen.queryByTestId('voice-agent-stability')).toBeNull();
    expect(screen.queryByTestId('voice-agent-speed')).toBeNull();
  });

  it('a stored model the provider no longer lists is shown as such, not swapped', async () => {
    setup();
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          provider: 'gemini',
          setups: {
            ...s.preferences.voiceAgent.setups,
            gemini: { model: 'models/gone', sound: {} },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    const select = (await screen.findByTestId('voice-agent-model')) as HTMLSelectElement;
    expect(select.value).toBe('models/gone');
    expect(select).toHaveTextContent('models/gone (no longer offered)');
  });

  it('ElevenLabs shows its own controls in order, with ElevenLabs defaults', async () => {
    setup();
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          provider: 'elevenlabs',
          setups: {
            ...s.preferences.voiceAgent.setups,
            elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: {} },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    await screen.findByTestId('voice-agent-sound');
    fireEvent.click(screen.getByTestId('voice-agent-sound-toggle'));
    const group = screen.getByTestId('settings-calls');
    const titles = [...group.querySelectorAll('.set-row-title')].map((t) => t.textContent);
    expect(titles).toEqual([
      'Call with',
      'Voice agent',
      // ElevenLabs' model is the one behind the voice, not the voice itself.
      'Model behind the voice',
      'Voice',
      'How it sounds',
      'Speech model',
      'Tone',
      'Expressive mode',
      'Stability',
      'Similarity',
      'Speed',
      'Reply eagerness',
      'Video sharpness',
      'Warn when a call costs',
      'End a call at a cost',
      'Pause when quiet for',
    ]);
    expect(screen.getByTestId('voice-agent-stability-value')).toHaveTextContent('0.5');
    expect(screen.getByTestId('voice-agent-speed-value')).toHaveTextContent('1×');
    expect(screen.getByTestId('voice-agent-stability-row')).toHaveTextContent('Expressive');
    expect(screen.getByTestId('voice-agent-stability-row')).toHaveTextContent('Steady');
    expect(screen.getByTestId('voice-agent-eagerness-normal')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const speech = screen.getByTestId('voice-agent-speechModel') as HTMLSelectElement;
    expect([...speech.options].map((o) => o.textContent)).toEqual([
      'ElevenLabs default',
      'Eleven v3 conversational',
      'Flash v2.5',
    ]);
  });

  it('a sound control writes into the provider setup', async () => {
    const server = setup();
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          provider: 'elevenlabs',
          setups: {
            ...s.preferences.voiceAgent.setups,
            elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: {} },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-agent-sound-toggle'));
    fireEvent.click(await screen.findByTestId('voice-agent-eagerness-eager'));
    await waitFor(() => expect(server.writes).toHaveLength(1));
    expect(agentWrite(server.writes[0]!).setups.elevenlabs!.sound).toEqual({ eagerness: 'eager' });
  });

  it('tone is kept per voice and saved when the box loses focus', async () => {
    const server = setup();
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: {
          provider: 'gemini',
          setups: {
            ...s.preferences.voiceAgent.setups,
            gemini: { model: 'models/gemini-3.8-live', voice: 'Kore', sound: {} },
          },
        },
      },
    }));
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-agent-sound-toggle'));
    const tone = await screen.findByTestId('voice-agent-tone');
    fireEvent.change(tone, { target: { value: 'Calm and sincere. [slow] when explaining.' } });
    expect(server.writes).toHaveLength(0);
    fireEvent.blur(tone);
    await waitFor(() =>
      expect(server.writes).toContainEqual({
        voiceTones: { 'gemini:Kore': 'Calm and sincere. [slow] when explaining.' },
      }),
    );
  });

  it('Refresh asks every online host with the key to read the lists again', async () => {
    setup();
    const sent = fakeWs();
    reportHost('d1', {
      hostName: 'hetzner',
      voiceKeys: { gemini: true, openai: false, groq: false },
      voiceCatalog: { gemini: { at: 1, error: 'Gemini model list failed: HTTP 500' } },
    });
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-agent-model-refresh'));
    expect(sent).toContainEqual({
      type: 'host.voice_catalog_refresh',
      hostId: 'd1',
      provider: 'gemini',
    });
  });

  it('says beside the provider that its credits are out, and when they return', async () => {
    setup();
    reportHost('d1', {
      hostName: 'hetzner',
      voiceKeys: { gemini: true, openai: false, groq: false },
      voiceCatalog: CATALOG,
      voiceLimits: [{ provider: 'gemini', resetsAt: Date.UTC(2026, 10, 30, 10, 4) }],
    });
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('voice-attention-0')).toHaveTextContent(
      'Out of credits · resets 10:04 UTC 30 Nov',
    );
  });

  it('says nothing beside a provider that has credits', async () => {
    setup();
    renderSettings('/settings/voice');
    await screen.findByTestId('voice-agent-provider');
    expect(screen.queryByTestId('voice-attention-0')).toBeNull();
  });

  it('says why there is no list: a failed read, or no key anywhere', async () => {
    setup();
    reportHost('d1', {
      hostName: 'hetzner',
      voiceKeys: { gemini: true, openai: false, groq: false },
      voiceCatalog: { gemini: { at: 1, error: 'Gemini model list failed: HTTP 403' } },
    });
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('voice-agent-model-status')).toHaveTextContent(
      "Could not read Gemini's models: hetzner: Gemini model list failed: HTTP 403",
    );
    // The harness does not apply the write; switch the store to see OpenAI's state.
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        voiceAgent: { ...s.preferences.voiceAgent, provider: 'openai' },
      },
    }));
    await waitFor(() =>
      expect(screen.getByTestId('voice-agent-model-status')).toHaveTextContent(
        'Add an API key for OpenAI in Settings → Connected services',
      ),
    );
    expect(screen.queryByTestId('voice-agent-model-refresh')).toBeNull();
  });
});

describe('Agents calling you and Calls', () => {
  it('Answer automatically is offered only while agents can call', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    // Folded away, saying only whether it is on.
    expect(await screen.findByTestId('settings-agents-calling-summary')).toHaveTextContent('On');
    fireEvent.click(screen.getByTestId('settings-agents-calling-toggle'));
    expect(await screen.findByTestId('agent-call-auto-answer-row')).toHaveTextContent(
      'Answer automatically in hands-free',
    );
    fireEvent.click(screen.getByTestId('agents-can-call'));
    await waitFor(() => expect(server.writes).toContainEqual({ agentsCanCall: false }));
    usePreferencesStore.setState((s) => ({
      preferences: { ...s.preferences, agentsCanCall: false },
    }));
    await waitFor(() => expect(screen.queryByTestId('agent-call-auto-answer-row')).toBeNull());
  });

  it('Pause when quiet for: Off by default, and writes the minutes', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const pills = await screen.findByTestId('pause-when-quiet');
    expect(
      within(pills)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Off', '2 min', '5 min', '10 min', '30 min']);
    expect(screen.getByTestId('pause-when-quiet-0')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('pause-when-quiet-10'));
    await waitFor(() => expect(server.writes).toContainEqual({ pauseWhenQuietMinutes: 10 }));
  });
});

describe('Video and spend guards', () => {
  it('Video sharpness: Low by default, and writes the choice', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    await screen.findByTestId('video-sharpness');
    expect(screen.getByTestId('video-sharpness-low')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('video-sharpness-high')).toHaveTextContent('High, text is readable');
    fireEvent.click(screen.getByTestId('video-sharpness-high'));
    await waitFor(() => expect(server.writes).toContainEqual({ videoSharpness: 'high' }));
  });

  it('the cost warning starts at $1 and writes a new amount', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const input = await screen.findByTestId('call-cost-warn');
    expect(input).toHaveValue(1);
    fireEvent.change(input, { target: { value: '2.5' } });
    await waitFor(() => expect(server.writes).toContainEqual({ callCostWarnUsd: 2.5 }));
  });

  it('the shut-off is off by default, and its amount shows only once it is on', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    const toggle = await screen.findByTestId('call-cost-stop');
    expect(toggle).not.toBeChecked();
    expect(screen.queryByTestId('call-cost-stop-usd')).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(server.writes).toContainEqual({ callCostAutoStop: true }));
    expect(await screen.findByTestId('call-cost-stop-usd')).toHaveValue(5);
  });
});

describe('Call mode', () => {
  it('Voice agent by default; the chat’s agent writes callMode direct', async () => {
    const server = setup();
    renderSettings('/settings/voice');
    expect(await screen.findByTestId('call-mode-proxy')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('call-mode-proxy')).toHaveTextContent('Voice agent');
    expect(screen.getByTestId('call-mode-direct')).toHaveTextContent('Chat’s agent');
    fireEvent.click(screen.getByTestId('call-mode-direct'));
    await waitFor(() => expect(server.writes).toContainEqual({ callMode: 'direct' }));
  });

  it('with the chat’s agent there are no voice agent rows, and the speech steps show instead', async () => {
    setup();
    usePreferencesStore.setState((s) => ({
      preferences: { ...s.preferences, callMode: 'direct' },
    }));
    renderSettings('/settings/voice');
    await screen.findByTestId('call-mode');
    expect(screen.queryByTestId('voice-agent-provider')).toBeNull();
    expect(await screen.findByTestId('direct-unreported')).toBeInTheDocument();
  });
});

describe('Voice devices follow the call', () => {
  it('a device has no way of answering of its own, and no speaking-aloud prompt', async () => {
    setup();
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-more-devices-open'));
    expect(await screen.findByTestId('voice-device-add-open')).toBeInTheDocument();
    expect(screen.queryByTestId('voice-device-answer')).toBeNull();
    expect(screen.queryByTestId('prompt-voice-device')).toBeNull();
    expect(screen.queryByText('Speaking aloud')).toBeNull();
  });

  it('the shared speech engine a direct answer reads aloud with is under Spoken alerts', async () => {
    setup();
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('settings-spoken-speech-toggle'));
    expect(await screen.findByTestId('tts-voice')).toBeInTheDocument();
  });
});
