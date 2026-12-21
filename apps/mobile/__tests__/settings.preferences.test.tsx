// Settings → Manager and Settings → Voice (design/settings-redesign), plus the
// account-preferences store behind them (GET/PATCH /api/settings, spec/14 §
// `/settings` details). Account-wide rows write a partial PATCH through
// `api.setPreferences` exactly as web does and report a failed write rather
// than swallowing it. Voice's Speaking group is per host (the one picked in
// the switcher) and writes that host with `host.settings`.

import { usePresenceStore, usePreferencesStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react-test-renderer';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { snap } from '../src/components/settings/rows/SoundSlider';
import { DEFAULT_VOICE_AGENT, VOICE_AGENT_ENGINES, type VoiceCatalog } from '@patch/wire/audio';
import {
  renderRN as renderBase,
  findHost,
  queryHost,
  byTestId,
  byLabel,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { answerExplainer, usePermissionGate } from '../src/lib/permissionGate';
import { playCallSound } from '../src/lib/callSounds';
import { handsFreeFollowUpSeconds } from '../src/lib/preferences';
import {
  reportHost,
  resetHosts,
  seedSettings,
  settingsFixture,
  setAccountKeys,
  putSettings,
  currentSettings,
} from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';

const canRing = vi.hoisted(() => ({ value: true }));
vi.mock('../src/lib/ringModule', () => ({
  canRingFullScreen: vi.fn(async () => canRing.value),
  openFullScreenSettings: vi.fn(async () => undefined),
}));

const send = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
vi.mock('../src/lib/callSounds', () => ({ playCallSound: vi.fn(async () => undefined) }));
mockClientApi({
  settings: vi.fn(),
  setPreferences: vi.fn(),
  models: vi.fn(),
  managerHome: vi.fn(),
  managerHomeDraft: vi.fn(),
  setManagerHome: vi.fn(),
  getChat: vi.fn(),
  rotateChat: vi.fn(),
  getManagerFinished: vi.fn(),
  revoke: vi.fn(),
});

const CATALOGUE = [
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5' },
];

beforeEach(() => {
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: CATALOGUE });
  vi.mocked(api.managerHome).mockReset().mockResolvedValue({ hostId: 'home' });
  vi.mocked(api.getChat).mockReset().mockResolvedValue({ session: null });
  vi.mocked(api.rotateChat).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.getManagerFinished)
    .mockReset()
    .mockResolvedValue({ waiting: 0, sending: 0, lastSent: null });
  vi.mocked(api.managerHomeDraft).mockReset().mockResolvedValue({ message: 'user: hello' });
  vi.mocked(api.setManagerHome)
    .mockReset()
    .mockImplementation(async (hostId) => ({ hostId }));
  send.mockReset();
  __clearLastAlert();
  resetHosts();
  reportHost('home', { hostName: 'laptop', runsManager: true });
});

// Every tree is unmounted after its test, so a page left mounted cannot react
// to (and fetch for) the next test's store writes.
const mounted: ReturnType<typeof renderBase>[] = [];
function renderRN(el: React.ReactElement): ReturnType<typeof renderBase> {
  const r = renderBase(el);
  mounted.push(r);
  return r;
}

afterEach(() => {
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // already unmounted by the test
    }
  }
});

/** Open a row that opens (Voice calls folds most things away until it is pressed). */
async function open(r: ReturnType<typeof renderRN>, id: string): Promise<void> {
  await actAsync(async () => {
    findHost(r.root, byTestId(id)).props.onPress();
    await flush();
  });
}

async function pick(r: ReturnType<typeof renderRN>, picker: string, id: string): Promise<void> {
  await actAsync(() => findHost(r.root, byTestId(picker)).props.onPress());
  await actAsync(async () => {
    findHost(r.root, byTestId(`${picker}-option-${id}`)).props.onPress();
    await flush();
  });
}

/** Open the Thinking model dropdown; its options are `provider/id`. */
async function openModels(r: ReturnType<typeof renderRN>): Promise<void> {
  await actAsync(() => findHost(r.root, byTestId('voice-local-model-picker')).props.onPress());
}
const modelOption = (r: ReturnType<typeof renderRN>, option: string) =>
  queryHost(r.root, byTestId(`voice-local-model-picker-option-${option}`));

describe('sections before the settings have loaded', () => {
  it('draw a loading affordance, then the failure with a working Retry', async () => {
    const r = renderRN(<SettingsPageView pageId="manager" />);
    expect(findHost(r.root, byTestId('manager-loading'))).toBeTruthy();
    await actAsync(() => usePreferencesStore.setState({ error: 'HTTP 502' }));
    expect(textOf(findHost(r.root, byTestId('manager-error')))).toBe(
      'Couldn’t load settings: HTTP 502',
    );
    await actAsync(async () => {
      findHost(r.root, byLabel('Retry')).props.onPress();
      await flush();
    });
    expect(api.settings).toHaveBeenCalled();
    expect(findHost(r.root, byTestId('manager-wake-mode-off'))).toBeTruthy();
  });
});

const DEVICES = [
  {
    surfaceId: 'phone-1',
    surfaceKind: 'mobile',
    label: 'Pixel',
    issuedAt: 1,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: true,
  },
  {
    surfaceId: 'mac-1',
    surfaceKind: 'desktop',
    label: 'MacBook',
    issuedAt: 2,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: false,
  },
  {
    surfaceId: 'web-1',
    surfaceKind: 'web',
    label: 'Chrome',
    issuedAt: 3,
    status: 'online',
    lastHeartbeat: 1,
    isCurrent: false,
  },
] as never;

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
    speechModels: [{ id: 'eleven_v3_conversational', label: 'Eleven v3 conversational' }],
  },
};

function withAgent(agent: typeof DEFAULT_VOICE_AGENT): void {
  seedSettings({ preferences: { ...settingsFixture().preferences, voiceAgent: agent } });
}

describe('Voice calls: the voice agent', () => {
  beforeEach(() => {
    reportHost('home', {
      hostName: 'laptop',
      runsManager: true,
      voiceKeys: { gemini: true, openai: false, elevenlabs: true },
      voiceCatalog: CATALOG,
    });
  });

  it('offers the four providers and writes only the provider', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(queryHost(r.root, byTestId('voice-agent-provider-local'))).not.toBeNull();
    expect(
      findHost(r.root, byTestId('voice-agent-provider-gemini')).props.accessibilityState.selected,
    ).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-agent-provider-elevenlabs')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({
      voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'elevenlabs' },
    });
  });

  it('Local shows its own speech to text, model and text to speech, and writes only setups.local', async () => {
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(queryHost(r.root, byTestId('voice-agent-model'))).toBeNull();
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-local-stt-parakeet')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceAgent: {
        ...DEFAULT_VOICE_AGENT,
        provider: 'local',
        setups: {
          ...DEFAULT_VOICE_AGENT.setups,
          local: { ...DEFAULT_VOICE_AGENT.setups.local, stt: { engine: 'parakeet' } },
        },
      },
    });
  });

  it('Local sends the Claude subscription group to Providers when the account has no Claude sign-in', async () => {
    setAccountKeys({ openai: true });
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('voice-local-model-claude-subscription-addkey')))).toBe(
      'Sign in a Claude account in Providers',
    );
  });

  it('Local offers the models of each provider the account holds a key for, Anthropic and Groq included', async () => {
    setAccountKeys({ openai: true, anthropic: true, groq: true });
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await openModels(r);
    expect(modelOption(r, 'anthropic/claude-haiku-5-5')).not.toBeNull();
    expect(modelOption(r, 'groq/openai/gpt-oss-20b')).not.toBeNull();
    // No Gemini key on the account: no Gemini model to pick, a row to add the key instead.
    expect(modelOption(r, 'gemini/gemini-3.5-flash-lite')).toBeNull();
    expect(textOf(findHost(r.root, byTestId('voice-local-model-gemini-addkey')))).toBe(
      'Add a Gemini key in Connected services',
    );
    expect(queryHost(r.root, byTestId('voice-local-model-anthropic-addkey'))).toBeNull();
    await pick(r, 'voice-local-model-picker', 'anthropic/claude-haiku-5-5');
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceAgent: {
        ...DEFAULT_VOICE_AGENT,
        provider: 'local',
        setups: {
          ...DEFAULT_VOICE_AGENT.setups,
          local: {
            ...DEFAULT_VOICE_AGENT.setups.local,
            model: { provider: 'anthropic', id: 'claude-haiku-5-5' },
          },
        },
      },
    });
  });

  it('Local names the account key its chosen model needs when it is gone', () => {
    setAccountKeys({ openai: false, anthropic: true });
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    // The chosen OpenAI model stays shown as the choice, with a row to add its key.
    expect(textOf(findHost(r.root, byTestId('voice-local-model-picker')))).toBe(
      'GPT-6 Luna (unavailable)',
    );
    expect(textOf(findHost(r.root, byTestId('voice-local-model-openai-addkey')))).toBe(
      'Add an OpenAI key in Connected services',
    );
  });

  it('Local says why a provider’s models are missing, and offers none of that provider’s', async () => {
    setAccountKeys({ openai: true, anthropic: true });
    reportHost('home', {
      hostName: 'laptop',
      runsManager: true,
      voiceKeys: { openai: true, anthropic: true },
      voiceCatalog: {
        ...CATALOG,
        anthropic: { at: 2, error: 'Anthropic model list failed: HTTP 401' },
      },
    });
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('voice-local-model-status')))).toBe(
      "Could not read Anthropic's models: laptop: Anthropic model list failed: HTTP 401",
    );
    await openModels(r);
    expect(modelOption(r, 'openai/gpt-6-luna')).not.toBeNull();
    expect(modelOption(r, 'anthropic/claude-haiku-5-5')).toBeNull();
  });

  it('Local lists a provider’s recommended models and then the rest of its list, in one dropdown', async () => {
    setAccountKeys({ openai: true });
    reportHost('home', {
      hostName: 'laptop',
      runsManager: true,
      voiceKeys: { openai: true },
      voiceCatalog: {
        ...CATALOG,
        openai: {
          at: 2,
          localModels: [
            { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
            { id: 'gpt-4o', label: 'gpt-4o' },
          ],
        },
      },
    });
    seedSettings();
    putSettings({
      ...currentSettings()!,
      preferences: {
        ...currentSettings()!.preferences,
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'local' },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await openModels(r);
    expect(modelOption(r, 'openai/gpt-6-luna')).not.toBeNull();
    expect(modelOption(r, 'openai/gpt-4o')).not.toBeNull();
    await actAsync(() =>
      findHost(r.root, byTestId('voice-local-model-picker-search')).props.onChangeText('4o'),
    );
    expect(modelOption(r, 'openai/gpt-4o')).not.toBeNull();
    expect(modelOption(r, 'openai/gpt-6-luna')).toBeNull();
  });

  it('lists the models a host read, shows the default voice in use and lets another be picked', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    // A good list says nothing about itself.
    expect(queryHost(r.root, byTestId('voice-agent-model-status'))).toBeNull();
    // No voice is stored, so the default one is in use and its sound controls are there.
    expect(queryHost(r.root, byTestId('voice-agent-sound'))).not.toBeNull();
    await pick(r, 'voice-agent-voice', 'Kore');
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceAgent: {
        ...DEFAULT_VOICE_AGENT,
        setups: {
          ...DEFAULT_VOICE_AGENT.setups,
          gemini: { ...DEFAULT_VOICE_AGENT.setups.gemini, voice: 'Kore' },
        },
      },
    });
  });

  it('draws only the provider’s own controls, from its description, with ElevenLabs defaults', async () => {
    withAgent({
      provider: 'elevenlabs',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: {} },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(findHost(r.root, byTestId('voice-agent-sound'))).toBeTruthy();
    // It is folded until opened.
    expect(queryHost(r.root, byTestId('voice-agent-stability'))).toBeNull();
    await open(r, 'voice-agent-sound');
    for (const c of VOICE_AGENT_ENGINES.elevenlabs.controls) {
      expect(
        queryHost(
          r.root,
          byTestId(
            c.kind === 'slider' || c.kind === 'choice' || c.kind === 'list'
              ? `voice-agent-${c.key}-row`
              : c.kind === 'tone'
                ? 'voice-agent-tone-row'
                : `voice-agent-${c.key}`,
          ),
        ),
      ).not.toBeNull();
    }
    expect(queryHost(r.root, byTestId('voice-agent-matchTone'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('voice-agent-stability-value')))).toBe('0.5');
    expect(textOf(findHost(r.root, byTestId('voice-agent-speed-value')))).toBe('1×');
    expect(
      findHost(r.root, byTestId('voice-agent-eagerness-normal')).props.accessibilityState.selected,
    ).toBe(true);
  });

  it('a slider step writes the snapped value into the provider setup', async () => {
    withAgent({
      provider: 'elevenlabs',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: {} },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'voice-agent-sound');
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-agent-stability')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceAgent: expect.objectContaining({
        setups: expect.objectContaining({
          elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: { stability: 0.55 } },
        }),
      }),
    });
  });

  it('a dragged slider keeps showing the dragged value after release, until the saved one arrives', async () => {
    withAgent({
      provider: 'elevenlabs',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        elevenlabs: { model: 'claude-haiku-4-5', voice: 'v-rachel', sound: {} },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'voice-agent-sound');
    const track = findHost(r.root, byTestId('voice-agent-stability'));
    const touch = (x: number) => ({ nativeEvent: { locationX: x } });
    await actAsync(async () => {
      track.props.onLayout({ nativeEvent: { layout: { width: 100 } } });
      await flush();
    });
    await actAsync(async () => {
      track.props['onPanResponderGrant'](touch(90));
      track.props['onPanResponderRelease'](touch(90));
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalled();
    expect(textOf(findHost(r.root, byTestId('voice-agent-stability-value')))).toBe('0.9');
  });

  it('snap keeps a slider on its steps and inside its bounds', () => {
    const speed = VOICE_AGENT_ENGINES.openai.controls.find((c) => c.key === 'speed');
    if (speed?.kind !== 'slider') throw new Error('openai speed is a slider');
    expect(snap(speed, 0.97)).toBe(0.95);
    expect(snap(speed, 9)).toBe(1.5);
    expect(snap(speed, 0)).toBe(0.25);
  });

  it('tone is kept per voice and saved when the field loses focus', async () => {
    withAgent({
      provider: 'gemini',
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        gemini: { model: 'models/gemini-3.8-live', voice: 'Kore', sound: {} },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'voice-agent-sound');
    const tone = findHost(r.root, byTestId('voice-agent-tone'));
    await actAsync(async () => tone.props.onChangeText('Calm. [slow] when explaining.'));
    expect(api.setPreferences).not.toHaveBeenCalled();
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-agent-tone')).props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceTones: { 'gemini:Kore': 'Calm. [slow] when explaining.' },
    });
  });

  it('Refresh asks each online host with the key to read again', async () => {
    seedSettings();
    reportHost('home', {
      hostName: 'laptop',
      runsManager: true,
      voiceKeys: { gemini: true, openai: false, elevenlabs: true },
      voiceCatalog: { gemini: { at: 1, error: 'Gemini model list failed: HTTP 500' } },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await actAsync(async () =>
      findHost(r.root, byTestId('voice-agent-model-refresh')).props.onPress(),
    );
    expect(send).toHaveBeenCalledWith({
      type: 'host.voice_catalog_refresh',
      hostId: 'home',
      provider: 'gemini',
    });
  });

  it('a failed write is reported', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('nope'));
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('voice-agent-provider-openai')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()?.message).toContain('nope');
  });
});

describe('Voice calls: agents calling you and calls', () => {
  it('Answer automatically shows only while agents can call; both write', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    // Folded away, saying only whether it is on.
    expect(textOf(findHost(r.root, byTestId('settings-agents-calling-summary')))).toBe('On');
    await open(r, 'settings-agents-calling');
    expect(findHost(r.root, byTestId('agent-call-auto-answer'))).toBeTruthy();
    await actAsync(async () => {
      findHost(r.root, byTestId('agents-can-call')).props.onValueChange(false);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ agentsCanCall: false });
    seedSettings({ preferences: { ...settingsFixture().preferences, agentsCanCall: false } });
    const off = renderRN(<SettingsPageView pageId="voice" />);
    await open(off, 'settings-agents-calling');
    expect(queryHost(off.root, byTestId('agent-call-auto-answer'))).toBeNull();
  });

  it('turning agent calls on asks to ring full screen first, and stays off on Not now', async () => {
    canRing.value = false;
    seedSettings({ preferences: { ...settingsFixture().preferences, agentsCanCall: false } });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-agents-calling');
    await actAsync(async () => {
      findHost(r.root, byTestId('agents-can-call')).props.onValueChange(true);
      await flush();
    });
    expect(usePermissionGate.getState().pending?.kind).toBe('fullScreen');
    await actAsync(async () => {
      answerExplainer(false);
      await flush();
    });
    expect(api.setPreferences).not.toHaveBeenCalledWith({ agentsCanCall: true });
    canRing.value = true;
  });

  it('turning agent calls on where the phone may already ring full screen asks nothing', async () => {
    canRing.value = true;
    seedSettings({ preferences: { ...settingsFixture().preferences, agentsCanCall: false } });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-agents-calling');
    await actAsync(async () => {
      findHost(r.root, byTestId('agents-can-call')).props.onValueChange(true);
      await flush();
    });
    expect(usePermissionGate.getState().pending).toBeNull();
    expect(api.setPreferences).toHaveBeenLastCalledWith({ agentsCanCall: true });
  });

  it('on, with full-screen ringing refused, the row says so and offers Allow', async () => {
    canRing.value = false;
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-agents-calling');
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('agents-can-call-full-screen')))).toBe(
      'Can’t ring this phone full screen',
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('agents-can-call-allow')).props.onPress();
      await flush();
    });
    expect(usePermissionGate.getState().pending?.kind).toBe('fullScreen');
    await actAsync(async () => {
      answerExplainer(false);
      await flush();
    });
    canRing.value = true;
  });

  it('Call with: Voice agent by default, writes callMode', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(findHost(r.root, byTestId('call-mode-proxy')).props.accessibilityState.selected).toBe(
      true,
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('call-mode-direct')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ callMode: 'direct' });
  });

  it('Pause when quiet for: Off by default, writes minutes', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(findHost(r.root, byTestId('pause-when-quiet-0')).props.accessibilityState.selected).toBe(
      true,
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('pause-when-quiet-5')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ pauseWhenQuietMinutes: 5 });
  });

  it('Call sounds: 33% by default, writes the volume and plays a sample', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('call-sound-volume-value')))).toBe('33%');
    await actAsync(async () => {
      findHost(r.root, byTestId('call-sound-volume')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ callSoundVolume: 34 });
    expect(playCallSound).toHaveBeenCalledWith('connected');
  });
});

describe('Hands-free follow-up', () => {
  it('is 30 seconds by default and writes the chosen seconds, next to the address word', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    expect(
      findHost(r.root, byTestId('hands-free-follow-up-30')).props.accessibilityState.selected,
    ).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byTestId('hands-free-follow-up-60')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ handsFreeFollowUpSeconds: 60 });
  });

  it('what a call asks for follows a Settings edit', async () => {
    seedSettings();
    expect(handsFreeFollowUpSeconds()).toBe(30);
    await usePreferencesStore.getState().update({ handsFreeFollowUpSeconds: 10 });
    expect(handsFreeFollowUpSeconds()).toBe(10);
  });
});

describe('Voice calls: key status', () => {
  it('a hosted provider and a device’s dictation name the account key they lack', () => {
    reportHost('hetzner', { hostName: 'hetzner', voiceKeys: { gemini: true } });
    reportHost('home', { hostName: 'laptop', runsManager: true });
    const base = settingsFixture().preferences;
    seedSettings({
      devices: DEVICES,
      preferences: {
        ...base,
        voiceConfig: {
          ...base.voiceConfig,
          dictation: { phone: 'deepgram', computer: 'whisper', tidy: false },
        },
        voiceAgent: { ...DEFAULT_VOICE_AGENT, provider: 'openai' },
      },
    });
    const r = renderRN(
      <>
        <SettingsPageView pageId="dictation" />
        <SettingsPageView pageId="voice" />
      </>,
    );
    // This phone dictates with Deepgram; the others are folded under Other devices.
    expect(textOf(findHost(r.root, byTestId('dictation-phone-1-keys')))).toBe(
      'Needs a Deepgram key.',
    );
    expect(queryHost(r.root, byTestId('dictation-mac-1-keys'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('voice-keys')))).toBe('Needs an OpenAI key.');
  });

  it('clears the line live when the account key is set', async () => {
    reportHost('hetzner', { hostName: 'hetzner', voiceKeys: {} });
    const base = settingsFixture().preferences;
    seedSettings({
      devices: DEVICES,
      preferences: {
        ...base,
        voiceConfig: {
          ...base.voiceConfig,
          dictation: { phone: 'whisper', computer: 'deepgram', tidy: false },
        },
      },
    });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    await open(r, 'dictation-others');
    expect(queryHost(r.root, byTestId('dictation-mac-1-keys'))).not.toBeNull();
    await actAsync(() => setAccountKeys({ deepgram: true }));
    expect(queryHost(r.root, byTestId('dictation-mac-1-keys'))).toBeNull();
  });

  it('shows usage in tokens and credits, summed across hosts, with the plan', async () => {
    reportHost('home', {
      hostName: 'laptop',
      runsManager: true,
      voiceUsage: {
        monthUsd: 1,
        monthCalls: 2,
        allUsd: 2,
        allCalls: 5,
        monthSubscriptionTokens: 2500,
        allSubscriptionTokens: 2500,
        monthTokens: 1000,
        monthCredits: 2000,
        elevenLabsPlan: { used: 41304, limit: 185575 },
      },
    });
    reportHost('hetzner', {
      hostName: 'hetzner',
      voiceUsage: {
        monthUsd: 0,
        monthCalls: 1,
        allUsd: 0,
        allCalls: 1,
        monthSubscriptionTokens: 0,
        allSubscriptionTokens: 0,
        monthTokens: 500,
      },
    });
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('voice-usage-summary')))).toBe('3 calls this month');
    await open(r, 'voice-usage');
    expect(textOf(findHost(r.root, byTestId('voice-usage-month')))).toContain(
      '3 calls · 1,500 tokens · 2,000 ElevenLabs credits · 2,500 Claude subscription tokens',
    );
    expect(textOf(findHost(r.root, byTestId('voice-usage-plan')))).toContain(
      '41,304 of 185,575 credits used',
    );
  });
});

describe('Manager page', () => {
  it('draws its groups in order, with the redesign’s labels', () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Manager');
    const manager = findHost(r.root, byTestId('settings-manager'));
    expect(textOf(manager)).not.toContain('Enabled');
    expect(textOf(manager)).not.toContain('Quiet hours');
    expect(textOf(manager)).toContain('Start a fresh session daily');
    expect(textOf(findHost(r.root, byTestId('settings-manager-calls')))).toContain('Address word');
    // No host switcher: nothing here belongs to one host.
    reportHost('other', { hostName: 'mac' });
    expect(
      queryHost(renderRN(<SettingsPageView pageId="manager" />).root, byTestId('host-switcher')),
    ).toBeNull();
  });

  // spec/06 § Changing home: the user chooses, and sees the handover first.
  it('Home: choosing a host shows the drafted handover; Move sends what was approved', async () => {
    reportHost('mac', { hostName: 'mac', runsManager: false });
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('manager-home')))).toBe('laptop');
    await pick(r, 'manager-home', 'mac');
    expect(api.managerHomeDraft).toHaveBeenCalledWith('mac');
    expect(api.setManagerHome).not.toHaveBeenCalled();
    expect(textOf(findHost(r.root, byTestId('manager-home-handover')))).toContain(
      'Move from laptop to mac',
    );
    const message = (): ReturnType<typeof findHost> =>
      findHost(r.root, byTestId('manager-home-message'));
    expect(message().props.value).toBe('user: hello');
    await actAsync(() => message().props.onChangeText('carry on'));
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-home-move')).props.onPress();
      await flush();
    });
    expect(api.setManagerHome).toHaveBeenCalledWith('mac', 'carry on');
    expect(queryHost(r.root, byTestId('manager-home-handover'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('manager-home')))).toBe('mac');
  });

  it('Home: Cancel moves nothing, and a refused move is said', async () => {
    reportHost('mac', { hostName: 'mac', runsManager: false });
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    await pick(r, 'manager-home', 'mac');
    await actAsync(() => findHost(r.root, byTestId('manager-home-cancel')).props.onPress());
    expect(queryHost(r.root, byTestId('manager-home-handover'))).toBeNull();
    expect(api.setManagerHome).not.toHaveBeenCalled();

    vi.mocked(api.setManagerHome).mockRejectedValue(new Error('unknown_host: no host mac'));
    await pick(r, 'manager-home', 'mac');
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-home-move')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()).toMatchObject({
      title: 'Move failed',
      message: 'unknown_host: no host mac',
    });
    expect(findHost(r.root, byTestId('manager-home-handover'))).toBeTruthy();
  });

  const selected = (r: ReturnType<typeof renderRN>, id: string): boolean =>
    (findHost(r.root, byTestId(id)).props.accessibilityState as { selected: boolean }).selected;

  it('Finished chats: off by default; Batched writes managerWake and offers Every', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    expect(selected(r, 'manager-wake-mode-off')).toBe(true);
    expect(queryHost(r.root, byTestId('manager-wake-interval'))).toBeNull();
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-wake-mode-batched')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ managerWake: 'batched' });
    expect(selected(r, 'manager-wake-interval-30')).toBe(true);
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-wake-interval-60')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ managerWakeIntervalMinutes: 60 });
  });

  it('a failed write is reported and the choice keeps what the server holds', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('HTTP 503'));
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-wake-mode-each')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()).toEqual({
      title: 'Settings failed',
      message: 'HTTP 503',
      buttons: undefined,
    });
    expect(selected(r, 'manager-wake-mode-off')).toBe(true);
  });

  it('Context: This session from the server, Clear with nothing carried, and the window', async () => {
    vi.mocked(api.getChat).mockResolvedValue({
      session: { messages: 34, startedAt: Date.now() },
    });
    vi.mocked(api.rotateChat).mockResolvedValue({ ok: true });
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('manager-session')))).toContain('34 messages');
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-clear')).props.onPress();
      await flush();
    });
    expect(api.rotateChat).toHaveBeenCalledWith('thread_manager', { carry: false });
    expect(textOf(findHost(r.root, byTestId('manager-context-window-row')))).toContain(
      'messages, keeping the last 40',
    );
  });

  it('Home → Folder: the default, Change and Save through the server', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('manager-folder-path')))).toBe(
      '~/.patch/threads/manager',
    );
    await actAsync(() => findHost(r.root, byTestId('manager-folder-change')).props.onPress());
    await actAsync(() =>
      findHost(r.root, byTestId('manager-folder-input')).props.onChangeText(' /srv/work '),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-folder-save')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ managerFolder: '/srv/work' });
    expect(queryHost(r.root, byTestId('manager-folder-input'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('manager-folder-path')))).toBe('/srv/work');
  });

  it('Home → Folder: a refusal keeps the field open and shows why', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(
      new Error('/srv/nope is not a folder on laptop'),
    );
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    await actAsync(() => findHost(r.root, byTestId('manager-folder-change')).props.onPress());
    await actAsync(() =>
      findHost(r.root, byTestId('manager-folder-input')).props.onChangeText('/srv/nope'),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-folder-save')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('manager-folder-error')))).toContain(
      '/srv/nope is not a folder on laptop',
    );
    expect(findHost(r.root, byTestId('manager-folder-input'))).toBeDefined();
  });

  it('Finished chats shows what is waiting and when the last delivery went', async () => {
    vi.mocked(api.getManagerFinished).mockResolvedValue({
      waiting: 2,
      sending: 0,
      lastSent: { at: new Date().setHours(14, 30, 0, 0), chats: 1 },
    });
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('manager-finished-status')))).toBe(
      '2 waiting · last sent 14:30',
    );
  });

  it('a status the server could not give is said, not hidden', async () => {
    vi.mocked(api.getManagerFinished).mockRejectedValue(new Error('HTTP 502'));
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r.root, byTestId('manager-finished-status')))).toBe(
      'Could not read finished chats: HTTP 502',
    );
  });

  it('Finished chats has a title and no explainer', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    expect(textOf(findHost(r.root, byTestId('manager-wake')))).not.toContain('left out');
  });

  it('Clear refused while the Manager is working shows the server’s reason', async () => {
    const message =
      'Cannot clear the Manager while it is working. Try again when the turn has finished.';
    vi.mocked(api.getChat).mockResolvedValue({
      session: { messages: 34, startedAt: Date.now() },
    });
    vi.mocked(api.rotateChat).mockRejectedValue(new Error(message));
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    await actAsync(async () => {
      findHost(r.root, byTestId('manager-clear')).props.onPress();
      await flush();
    });
    expect(__getLastAlert()).toMatchObject({ title: 'Could not clear the session', message });
  });

  it('address word saves a new word, and an emptied field returns to the saved one', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    const field = (): ReturnType<typeof findHost> =>
      findHost(r.root, byTestId('manager-address-word'));
    await actAsync(() => field().props.onChangeText('  '));
    await actAsync(() => field().props.onBlur());
    expect(api.setPreferences).not.toHaveBeenCalled();
    expect(field().props.value).toBe('patch');
    await actAsync(() => field().props.onChangeText(' otto '));
    await actAsync(async () => {
      field().props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ addressWord: 'otto' });
  });

  it('offers the special threads’ model from the default host’s catalogue', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(api.models).toHaveBeenCalledWith('home');
    expect(textOf(findHost(r.root, byTestId('special-thread-model')))).toBe('Sonnet 5');
    await pick(r, 'special-thread-model', 'claude-opus-5');
    expect(api.setPreferences).toHaveBeenCalledWith({ specialThreadModel: 'claude-opus-5' });
    expect(textOf(findHost(r.root, byTestId('special-thread-model')))).toBe('Opus 5');
  });

  it('special threads’ model: no attached host, and a catalogue failure, are each said', async () => {
    resetHosts();
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(api.models).not.toHaveBeenCalled();
    expect(findHost(r.root, byTestId('special-thread-model-no-host'))).toBeTruthy();
    r.unmount();
    reportHost('a', { runsManager: true });
    usePresenceStore.getState().setHostOnline('b', false);
    vi.mocked(api.models).mockRejectedValue(new Error('host offline'));
    const r2 = renderRN(<SettingsPageView pageId="manager" />);
    await flush();
    expect(textOf(findHost(r2.root, byTestId('special-thread-model-error')))).toBe(
      'Couldn’t load the model list: host offline',
    );
  });

  it('a feature switch is off by default and writes only its own account setting', async () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
    const r = renderRN(<SettingsPageView pageId="experimental" />);
    const toggle = findHost(r.root, byTestId('experimental-terminal'));
    expect(toggle.props.value).toBe(false);
    await actAsync(async () => {
      toggle.props.onValueChange(true);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ experimentalTerminal: true });
  });

  it('Show Inbox switch writes experimentalInbox', async () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
    const r = renderRN(<SettingsPageView pageId="experimental" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('experimental-inbox')).props.onValueChange(true);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ experimentalInbox: true });
  });

  it('Show Triage switch is off by default and writes experimentalTriage', async () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
    const r = renderRN(<SettingsPageView pageId="experimental" />);
    const toggle = findHost(r.root, byTestId('experimental-triage'));
    expect(toggle.props.value).toBe(false);
    await actAsync(async () => {
      toggle.props.onValueChange(true);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ experimentalTriage: true });
  });

  it('rotation switch and time write through; an invalid time is refused', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="manager" />);
    await actAsync(async () => {
      findHost(r.root, byTestId('rotation-enabled')).props.onValueChange(false);
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ rotationEnabled: false });
    await actAsync(() => findHost(r.root, byTestId('rotation-time')).props.onChangeText('03:15'));
    await actAsync(async () => {
      findHost(r.root, byTestId('rotation-time')).props.onBlur();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ rotationTime: '03:15' });
    vi.mocked(api.setPreferences).mockClear();
    await actAsync(() => findHost(r.root, byTestId('rotation-time')).props.onChangeText('3pm'));
    await actAsync(() => findHost(r.root, byTestId('rotation-time')).props.onBlur());
    expect(api.setPreferences).not.toHaveBeenCalled();
    expect(__getLastAlert()?.message).toBe('Fresh session at must be a 24-hour time like 07:30.');
    expect(findHost(r.root, byTestId('rotation-time')).props.value).toBe('03:15');
  });

  it('writePreferences reports a failure by name', async () => {
    seedSettings();
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('HTTP 401'));
    writePreferences({ reach: 'notify' });
    await flush();
    expect(__getLastAlert()).toEqual({
      title: 'Settings failed',
      message: 'HTTP 401',
      buttons: undefined,
    });
  });
});

describe('Speech on the host (spoken alerts, read-aloud, direct replies)', () => {
  const reportVoices = (): void => {
    reportHost('d1', {
      ttsVoices: {
        kokoro: {
          voices: [
            { id: 'af_heart', name: 'Heart (American F)' },
            { id: 'bm_george', name: 'George (British M)' },
          ],
        },
        openai: { voices: [{ id: 'coral', name: 'coral' }] },
        deepgram: {
          voices: [
            { id: 'aura-2-thalia-en', name: 'Thalia (American)' },
            { id: 'aura-2-draco-en', name: 'Draco (British)' },
          ],
        },
      },
    });
  };

  it('a Kokoro voice writes the shared setting, and there is no chat title setting', async () => {
    reportVoices();
    seedSettings({
      preferences: { ...settingsFixture().preferences, kokoroVoice: 'af_heart' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(textOf(findHost(r.root, byTestId('tts-voice')))).toBe('Heart (American F) (default)');
    await pick(r, 'tts-voice', 'bm_george');
    expect(api.setPreferences).toHaveBeenLastCalledWith({ kokoroVoice: 'bm_george' });
    expect(queryHost(r.root, byTestId('chat-name-interval'))).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('warns when a host takes over 5s to first Kokoro audio, and only on Kokoro', async () => {
    reportHost('d1', { kokoroFirstChunkMs: 9000 });
    seedSettings({ preferences: { ...settingsFixture().preferences, ttsBackend: 'kokoro' } });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(textOf(findHost(r.root, byTestId('kokoro-slow-row')))).toContain('first audio takes 9s');
    r.unmount();
    seedSettings({ preferences: { ...settingsFixture().preferences, ttsBackend: 'openai' } });
    const r2 = renderRN(<SettingsPageView pageId="voice" />);
    await open(r2, 'settings-spoken-speech');
    expect(queryHost(r2.root, byTestId('kokoro-slow-row'))).toBeNull();
  });

  it('chooses OpenAI to speak and writes its own voice setting', async () => {
    reportVoices();
    seedSettings({
      preferences: { ...settingsFixture().preferences, ttsBackend: 'openai' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    await pick(r, 'tts-voice', 'coral');
    expect(api.setPreferences).toHaveBeenLastCalledWith({ openaiVoice: 'coral' });
  });

  it('chooses Deepgram to speak and writes its own voice setting', async () => {
    reportVoices();
    seedSettings({
      preferences: { ...settingsFixture().preferences, ttsBackend: 'deepgram' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(textOf(findHost(r.root, byTestId('tts-voice')))).toBe('Thalia (American) (default)');
    await pick(r, 'tts-voice', 'aura-2-draco-en');
    expect(api.setPreferences).toHaveBeenLastCalledWith({ deepgramVoice: 'aura-2-draco-en' });
  });

  it('chooses an ElevenLabs model for speech outside a call from every model it lists, v4 included', async () => {
    reportVoices();
    reportHost('d1', {
      voiceCatalog: {
        elevenlabs: {
          speechModels: [{ id: 'eleven_flash_v2_5', label: 'Eleven Flash v2.5' }],
          unavailableSpeechModels: [
            { id: 'eleven_v4', label: 'Eleven v4', reason: 'unsupported_model' },
          ],
          voices: [],
          at: 1,
        },
      },
    });
    await actAsync(() => setAccountKeys({ elevenlabs: true }));
    seedSettings({
      preferences: { ...settingsFixture().preferences, ttsBackend: 'elevenlabs' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(textOf(findHost(r.root, byTestId('elevenlabs-speech-model')))).toBe('Automatic');
    await pick(r, 'elevenlabs-speech-model', 'eleven_v4');
    expect(api.setPreferences).toHaveBeenLastCalledWith({ elevenLabsSpeechModel: 'eleven_v4' });
  });

  it('Local speaking with ElevenLabs offers the call model: only those the live stream accepts', async () => {
    reportHost('d1', {
      voiceCatalog: {
        elevenlabs: {
          speechModels: [{ id: 'eleven_turbo_v2_5', label: 'Eleven Turbo v2.5' }],
          voices: [],
          at: 1,
        },
      },
    });
    await actAsync(() => setAccountKeys({ elevenlabs: true }));
    seedSettings();
    const local = (backend: 'elevenlabs' | 'openai') => ({
      ...DEFAULT_VOICE_AGENT,
      provider: 'local' as const,
      setups: {
        ...DEFAULT_VOICE_AGENT.setups,
        local: { ...DEFAULT_VOICE_AGENT.setups.local, tts: { backend } },
      },
    });
    putSettings({
      ...currentSettings()!,
      preferences: { ...currentSettings()!.preferences, voiceAgent: local('elevenlabs') },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('elevenlabs-model')))).toBe('Automatic');
    await pick(r, 'elevenlabs-model', 'eleven_turbo_v2_5');
    expect(api.setPreferences).toHaveBeenLastCalledWith({ elevenLabsModel: 'eleven_turbo_v2_5' });
    await actAsync(async () => {
      putSettings({
        ...currentSettings()!,
        preferences: { ...currentSettings()!.preferences, voiceAgent: local('openai') },
      });
      await flush();
    });
    expect(queryHost(r.root, byTestId('elevenlabs-model'))).toBeNull();
  });

  it('until a voice is chosen, shows the engine speaking in its default: the first it lists', async () => {
    reportVoices();
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(textOf(findHost(r.root, byTestId('tts-voice-row')))).toContain('(default)');
  });

  it('with no host online, shows the voice control and says why it has no voices', async () => {
    resetHosts();
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'settings-spoken-speech');
    expect(findHost(r.root, byTestId('tts-voice'))).toBeTruthy();
    expect(textOf(findHost(r.root, byTestId('tts-voice-row')))).toContain('No host is online');
  });
});

describe('Dictation page: when to send (shared)', () => {
  it('shows the current pause and writes the chosen one', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    expect(findHost(r.root, byTestId('dictation-pause-10')).props.accessibilityState).toMatchObject(
      {
        selected: true,
      },
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('dictation-pause-5')).props.onPress();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ dictationPauseSeconds: 5 });
  });

  it('turn detection is on by default and can be turned off', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    const section = findHost(r.root, byTestId('settings-voice-dictation'));
    expect(textOf(section)).toContain('Send anyway after a pause of');
    const toggle = findHost(r.root, byTestId('dictation-turn-detection'));
    expect(toggle.props.value).toBe(true);
    await actAsync(async () => {
      toggle.props.onValueChange(false);
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ dictationTurnDetection: false });
  });
});

describe('Dictation page: one engine per device', () => {
  it('this device first, with only the engines it can run; the others folded under Other devices', async () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    expect(textOf(findHost(r.root, byTestId('dictation-device-phone-1')))).toMatch(
      /This device.*Built-in speech/,
    );
    expect(
      findHost(r.root, byTestId('dictation-device-phone-1-device')).props.accessibilityState
        .selected,
    ).toBe(true);
    expect(textOf(findHost(r.root, byTestId('dictation-others-summary')))).toBe('2');
    expect(queryHost(r.root, byTestId('dictation-device-mac-1'))).toBeNull();
    await open(r, 'dictation-others');
    // Parakeet only in the desktop app; the phone recogniser only on a phone.
    expect(findHost(r.root, byTestId('dictation-device-mac-1-local'))).toBeTruthy();
    expect(queryHost(r.root, byTestId('dictation-device-web-1-local'))).toBeNull();
    expect(queryHost(r.root, byTestId('dictation-device-mac-1-device'))).toBeNull();
  });

  it('marks only the engines that transcribe live with a Live mark', () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    const chip = (engine: string) =>
      queryHost(
        findHost(r.root, byTestId(`dictation-device-phone-1-${engine}`)),
        byTestId('dictation-live-chip'),
      );
    for (const live of ['device', 'deepgram', 'elevenlabs', 'host'])
      expect(chip(live)).toBeTruthy();
    for (const notLive of ['groq', 'whisper']) expect(chip(notLive)).toBeNull();
  });

  it('the Live mark is an icon whose words open in a popover when tapped', () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    const mark = findHost(
      findHost(r.root, byTestId('dictation-device-phone-1-deepgram')),
      byTestId('dictation-live-chip'),
    );
    expect(queryHost(r.root, byTestId('dictation-live-popover'))).toBeNull();
    act(() => mark.props.onPress());
    expect(findHost(r.root, byTestId('dictation-live-popover'))).toBeTruthy();
    act(() => findHost(r.root, byTestId('dictation-live-popover-backdrop')).props.onPress());
    expect(queryHost(r.root, byTestId('dictation-live-popover'))).toBeNull();
  });

  it('a change writes that device’s own engine', async () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    await open(r, 'dictation-others');
    await actAsync(async () => {
      findHost(r.root, byTestId('dictation-device-mac-1-local')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      deviceDictation: { 'mac-1': 'local' },
    });
  });

  it('tidy-up is offered only for an engine it applies to', () => {
    seedSettings({ devices: DEVICES });
    // This phone runs Android speech, a live engine: tidy-up is there.
    const live = renderRN(<SettingsPageView pageId="dictation" />);
    expect(findHost(live.root, byTestId('dictation-tidy-off'))).toBeTruthy();
    const base = settingsFixture().preferences;
    seedSettings({
      devices: DEVICES,
      preferences: { ...base, deviceDictation: { 'phone-1': 'whisper' } },
    });
    const clip = renderRN(<SettingsPageView pageId="dictation" />);
    expect(queryHost(clip.root, byTestId('dictation-tidy-off'))).toBeNull();
  });

  it('tidy-up is one choice with Off; an engine written is the one speech-to-text setting', async () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    expect(textOf(findHost(r.root, byTestId('dictation-tidy-row')))).toMatch(
      /Off.*Groq Whisper.*Whisper on host.*Parakeet on host.*ElevenLabs Scribe/,
    );
    expect(findHost(r.root, byTestId('dictation-tidy-off')).props.accessibilityState.selected).toBe(
      true,
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('dictation-tidy-parakeet')).props.onPress();
      await flush();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({
      voiceConfig: expect.objectContaining({
        speechToText: 'parakeet',
        dictation: { phone: 'device', computer: 'whisper', tidy: true },
      }),
    });
  });

  it('there is no separate host or call speech setting on this page any more', () => {
    seedSettings({ devices: DEVICES });
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    expect(queryHost(r.root, byTestId('host-speech-row'))).toBeNull();
    expect(queryHost(r.root, byTestId('stt-row'))).toBeNull();
  });
});

describe('Voice page: frame', () => {
  it('draws the call, then more folded away — no Speaking, no Dictation', () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Voice calls');
    expect(findHost(r.root, byTestId('settings-calls'))).toBeTruthy();
    expect(findHost(r.root, byTestId('voice-provider'))).toBeTruthy();
    expect(findHost(r.root, byTestId('settings-voice-more'))).toBeTruthy();
    for (const id of [
      'voice-more-devices',
      'voice-more-speakers',
      'settings-agents-calling',
      'voice-instructions-section',
      'settings-spoken-speech',
    ]) {
      expect(findHost(r.root, byTestId(id))).toBeTruthy();
    }
    expect(queryHost(r.root, byTestId('settings-voice-speaking'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-voice-dictation'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-voice-meeting'))).toBeNull();
    // No "Speaking aloud" prompt, and no per-device answer.
    expect(queryHost(r.root, byTestId('voice-device-answer-row'))).toBeNull();
    expect(queryHost(r.root, byTestId('settings-voice-device-prompt'))).toBeNull();
  });

  it('with the chat’s agent there is no voice agent, and the speech steps show instead', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(queryHost(r.root, byTestId('voice-provider'))).toBeNull();
    expect(findHost(r.root, byTestId('direct-stt-row'))).toBeTruthy();
    expect(findHost(r.root, byTestId('direct-agent-row'))).toBeTruthy();
    expect(findHost(r.root, byTestId('direct-tts-row'))).toBeTruthy();
    // Silero's defaults show until picked, and a pick is written.
    expect(textOf(findHost(r.root, byTestId('direct-vad-threshold-value')))).toBe('0.7');
    expect(findHost(r.root, byTestId('direct-vad-min-speech')).props.value).toBe('200');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-vad-threshold')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallVadThreshold: 0.75 });
    // Video is a section of its own, and the cost guards apply to every call.
    expect(findHost(r.root, byTestId('settings-video'))).toBeTruthy();
    expect(findHost(r.root, byTestId('settings-cost'))).toBeTruthy();
  });

  it('the shortest speech that counts is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-vad-min-speech')).props.onChangeText('400');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-vad-min-speech')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallMinSpeechMs: 400 });
  });

  it('the interrupt speech is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-interrupt')).props.onChangeText('600');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-interrupt')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallInterruptMinSpeechMs: 600 });
  });

  it('the wait before replying is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-turn-end')).props.onChangeText('45000');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-turn-end')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallTurnEndQuietMs: 45000 });
  });

  it('the wait before replying can be switched off, which hides its milliseconds', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: {
        ...settingsFixture().preferences,
        callMode: 'direct',
        directCallTurnEndQuietEnabled: false,
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(queryHost(r.root, byTestId('direct-turn-end'))).toBeNull();
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-turn-end-enabled')).props.onValueChange(true);
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallTurnEndQuietEnabled: true });
  });
  it('the pause before checking is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-pause')).props.onChangeText('0');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-pause')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallPauseMs: 0 });
  });

  it('Deepgram Flux brings its own end-of-turn settings at Deepgram’s defaults, in place of Smart Turn’s', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: {
        ...settingsFixture().preferences,
        callMode: 'direct',
        directCall: {
          stt: { engine: 'deepgram-flux', model: 'flux-general-en' },
          tts: { engine: 'device' },
        },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(queryHost(r.root, byTestId('direct-pause'))).toBeNull();
    expect(textOf(findHost(r.root, byTestId('flux-eot-threshold-value')))).toBe('0.7');
    expect(findHost(r.root, byTestId('flux-eot-timeout')).props.value).toBe('5000');
    expect(queryHost(r.root, byTestId('flux-eager-threshold'))).toBeNull();
    await actAsync(async () => {
      findHost(r.root, byTestId('flux-eot-threshold')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallFluxEotThreshold: 0.75 });
  });

  it('the Flux silence limit is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: {
        ...settingsFixture().preferences,
        callMode: 'direct',
        directCall: {
          stt: { engine: 'deepgram-flux', model: 'flux-general-en' },
          tts: { engine: 'device' },
        },
      },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    await actAsync(async () => {
      findHost(r.root, byTestId('flux-eot-timeout')).props.onChangeText('8000');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('flux-eot-timeout')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallFluxEotTimeoutMs: 8000 });
  });

  it('the speech end band shows Silero’s 0.15 and is written when moved', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(textOf(findHost(r.root, byTestId('direct-end-band-value')))).toBe('0.15');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-end-band')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallEndBand: 0.2 });
  });

  it('the finished-speaking threshold shows Smart Turn’s default and is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(textOf(findHost(r.root, byTestId('direct-turn-complete-value')))).toBe('0.5');
    await actAsync(async () => {
      findHost(r.root, byTestId('direct-turn-complete')).props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' },
      });
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ directCallTurnComplete: 0.51 });
  });

  it('the no-speech confidence shows Whisper’s default and is written when picked', async () => {
    seedSettings({
      devices: [
        {
          surfaceId: 'phone-1',
          surfaceKind: 'mobile',
          label: 'Pixel',
          issuedAt: 1,
          status: 'online',
          lastHeartbeat: 1,
          lastSeenAt: Date.now(),
          isCurrent: true,
          speechEngines: { stt: [], tts: [] },
        },
      ] as never,
      preferences: { ...settingsFixture().preferences, callMode: 'direct' },
    });
    const r = renderRN(<SettingsPageView pageId="voice" />);
    await open(r, 'speech-fine-tuning');
    expect(findHost(r.root, byTestId('stt-no-speech')).props.value).toBe('0.6');
    await actAsync(async () => {
      findHost(r.root, byTestId('stt-no-speech')).props.onChangeText('0.4');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('stt-no-speech')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ sttNoSpeechThreshold: 0.4 });
    expect(findHost(r.root, byTestId('stt-logprob')).props.value).toBe('-1');
    await actAsync(async () => {
      findHost(r.root, byTestId('stt-logprob')).props.onChangeText('-0.8');
    });
    await actAsync(async () => {
      findHost(r.root, byTestId('stt-logprob')).props.onBlur();
    });
    expect(api.setPreferences).toHaveBeenLastCalledWith({ sttLogprobThreshold: -0.8 });
  });

  it('Dictation is its own page: engines and when to send; Meetings has its own', () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="dictation" />);
    expect(textOf(findHost(r.root, byTestId('settings-page-title')))).toBe('Dictation');
    expect(findHost(r.root, byTestId('settings-voice-dictation-engines'))).toBeTruthy();
    expect(findHost(r.root, byTestId('settings-voice-dictation'))).toBeTruthy();
    expect(queryHost(r.root, byTestId('settings-voice-meeting'))).toBeNull();
    const m = renderRN(<SettingsPageView pageId="meetings" />);
    expect(textOf(findHost(m.root, byTestId('settings-page-title')))).toBe('Meetings');
    expect(findHost(m.root, byTestId('meeting-engine'))).toBeTruthy();
  });

  it('opens the voice devices into a card of their own, and closes it again', async () => {
    seedSettings();
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(queryHost(r.root, byTestId('settings-voice-devices'))).toBeNull();
    await open(r, 'voice-more-devices');
    expect(findHost(r.root, byTestId('settings-voice-devices'))).toBeTruthy();
    expect(queryHost(r.root, byTestId('voice-more-devices'))).toBeNull();
    await open(r, 'settings-voice-devices-close');
    expect(queryHost(r.root, byTestId('settings-voice-devices'))).toBeNull();
  });

  it('the voice agent waits for settings to load', () => {
    const r = renderRN(<SettingsPageView pageId="voice" />);
    expect(findHost(r.root, byTestId('calls-loading'))).toBeTruthy();
    expect(queryHost(r.root, byTestId('voice-dictation-backend-local'))).toBeNull();
  });
});
