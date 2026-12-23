// Settings → Read aloud: the switch opens the voice picker instead of saving, the picker saves the
// voice with the switch, and the page shows the voice and the device's speed.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import { api } from '../src/api/rest';
import {
  reportHost,
  resetHosts,
  setAccountKeys,
  seedSettings,
  settingsFixture,
} from './testUtils/settingsFixtures';
import { mockClientApi } from './testUtils/mockClientApi';
import { SettingsPageView } from '../src/components/settings/PageView';
import { useReadRate } from '../src/lib/readRate';
import { useUiStore } from '../src/stores/uiStore';

const send = vi.hoisted(() => vi.fn());
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send }) }));
const setProviderKey = vi.fn();
mockClientApi({ settings: vi.fn(), setPreferences: vi.fn(), models: vi.fn(), setProviderKey });

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const get = (r: R, id: string): ReturnType<typeof findHost> => findHost(r.root, byTestId(id));
const has = (r: R, id: string): boolean => queryHost(r.root, byTestId(id)) !== null;

async function open(pageId: string): Promise<R> {
  const r = renderRN(<SettingsPageView pageId={pageId} />);
  mounted.push(r);
  await flush();
  return r;
}
async function press(r: R, id: string): Promise<void> {
  await actAsync(async () => {
    get(r, id).props.onPress();
    await flush();
  });
}
async function pick(r: R, picker: string, id: string): Promise<void> {
  await press(r, picker);
  await press(r, `${picker}-option-${id}`);
}
async function turnOn(r: R): Promise<void> {
  await actAsync(async () => {
    get(r, 'experimental-readaloud').props.onValueChange(true);
    await flush();
  });
}

const kokoroVoices = {
  voices: [
    { id: 'af_heart', name: 'Heart' },
    { id: 'bm_george', name: 'George' },
  ],
};
const elevenVoices = {
  voices: [
    { id: 'v1', name: 'Rachel' },
    { id: 'v2', name: 'Adam' },
  ],
};
const kokoroComponent = (state: 'installed' | 'not-installed') => ({
  id: 'kokoro',
  label: 'Kokoro',
  bytes: 340_000_000,
  state,
});

beforeEach(() => {
  vi.mocked(api.settings).mockReset().mockResolvedValue(settingsFixture());
  vi.mocked(api.setPreferences)
    .mockReset()
    .mockImplementation(async (patch) => ({
      preferences: { ...settingsFixture().preferences, ...patch },
    }));
  vi.mocked(api.models).mockReset().mockResolvedValue({ models: [] });
  setProviderKey.mockReset().mockImplementation(async () => {
    const { shared, preferences } = usePreferencesStore.getState();
    return { ...shared, settings: preferences };
  });
  send.mockReset();
  resetHosts();
  seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
  useUiStore.setState({ errors: [] } as never);
});

afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

describe('turning Read aloud on', () => {
  beforeEach(() => {
    reportHost('mac', { voiceLocal: { whisper: true, parakeet: true, kokoro: true } });
  });

  it('opens the picker and saves nothing', async () => {
    const r = await open('experimental');
    await turnOn(r);
    expect(has(r, 'voice-choice-sheet')).toBe(true);
    expect(textOf(get(r, 'voice-choice-save'))).toBe('Use this voice');
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('dismissing the picker changes nothing and leaves the switch off', async () => {
    const r = await open('experimental');
    await turnOn(r);
    await press(r, 'voice-choice-sheet-scrim');
    expect(has(r, 'voice-choice-sheet')).toBe(false);
    expect(api.setPreferences).not.toHaveBeenCalled();
    expect(get(r, 'experimental-readaloud').props.value).toBe(false);
  });

  it('saving turns it on together with the chosen voice', async () => {
    reportHost('mac', {
      voiceLocal: { whisper: true, parakeet: true, kokoro: true },
      ttsVoices: { kokoro: kokoroVoices },
    });
    const r = await open('experimental');
    await turnOn(r);
    await pick(r, 'voice-choice-voice', 'bm_george');
    await press(r, 'voice-choice-save');
    expect(api.setPreferences).toHaveBeenCalledWith({
      ttsBackend: 'kokoro',
      kokoroVoice: 'bm_george',
      experimentalReadAloud: true,
    });
    expect(has(r, 'voice-choice-sheet')).toBe(false);
  });

  it('starts on the engine the account already speaks with', async () => {
    reportHost('mac', {
      ttsVoices: { kokoro: kokoroVoices, elevenlabs: elevenVoices },
      voiceKeys: { elevenlabs: true },
    });
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend: 'elevenlabs' } });
    const r = await open('experimental');
    await turnOn(r);
    expect(get(r, 'voice-choice-elevenlabs').props.accessibilityState).toMatchObject({
      selected: true,
    });
  });

  it('a refused save keeps the picker open', async () => {
    vi.mocked(api.setPreferences).mockRejectedValue(new Error('nope'));
    const r = await open('experimental');
    await turnOn(r);
    await press(r, 'voice-choice-save');
    expect(has(r, 'voice-choice-sheet')).toBe(true);
    expect(JSON.stringify(useUiStore.getState())).toContain('nope');
  });
});

describe('a voice that needs something first', () => {
  it('a download goes to the computer chosen, then turns it on', async () => {
    reportHost('mac', {
      voiceLocal: { whisper: true, parakeet: true, kokoro: false },
      components: [kokoroComponent('not-installed')],
    });
    reportHost('box', {
      hostName: 'box',
      voiceLocal: { whisper: true, parakeet: true, kokoro: false },
      components: [kokoroComponent('not-installed')],
    });
    const r = await open('experimental');
    await turnOn(r);
    expect(textOf(get(r, 'voice-choice-save'))).toBe('Download');
    await pick(r, 'voice-choice-host', 'box');
    await press(r, 'voice-choice-save');
    expect(send).toHaveBeenCalledWith({
      type: 'host.component_install',
      hostId: 'box',
      componentId: 'kokoro',
    });
    expect(api.setPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ ttsBackend: 'kokoro', experimentalReadAloud: true }),
    );
  });

  it('with no computer to download to, the button is disabled', async () => {
    const r = await open('experimental');
    await turnOn(r);
    expect(get(r, 'voice-choice-save').props.disabled).toBe(true);
  });

  it('a key is typed in a secure field, sent, and not left in the sheet', async () => {
    setAccountKeys({});
    reportHost('mac', { ttsVoices: { kokoro: kokoroVoices } });
    const r = await open('experimental');
    await turnOn(r);
    await press(r, 'voice-choice-openai');
    const field = get(r, 'voice-choice-key');
    expect(field.props.secureTextEntry).toBe(true);
    expect(textOf(get(r, 'voice-choice-save'))).toBe('Save key');
    expect(get(r, 'voice-choice-save').props.disabled).toBe(true);
    await actAsync(async () => {
      field.props.onChangeText(' sk-test ');
      await flush();
    });
    await press(r, 'voice-choice-save');
    expect(setProviderKey).toHaveBeenCalledWith('openai', 'sk-test');
    // The key opens the engine's voices; Read aloud is on only once one is used.
    expect(api.setPreferences).not.toHaveBeenCalled();
    expect(JSON.stringify(useUiStore.getState())).not.toContain('sk-test');
    await actAsync(async () => {
      setAccountKeys({ openai: true });
      await flush();
    });
    expect(has(r, 'voice-choice-key')).toBe(false);
    await press(r, 'voice-choice-save');
    expect(api.setPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ ttsBackend: 'openai', experimentalReadAloud: true }),
    );
  });
});

describe('Settings → Read aloud', () => {
  it('shows the voice and its engine, and Change opens the picker without saving', async () => {
    reportHost('mac', { ttsVoices: { kokoro: kokoroVoices } });
    const r = await open('read-aloud');
    expect(textOf(get(r, 'read-aloud-voice-row'))).toContain('Kokoro');
    expect(textOf(get(r, 'read-aloud-voice-row'))).toContain('Heart');
    await press(r, 'read-aloud-change');
    expect(has(r, 'voice-choice-sheet')).toBe(true);
    expect(api.setPreferences).not.toHaveBeenCalled();
  });

  it('says what the voice still needs', async () => {
    setAccountKeys({});
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend: 'openai' } });
    const r = await open('read-aloud');
    expect(textOf(get(r, 'read-aloud-voice-row'))).toContain('needs a key');
  });

  it('the speed is chosen here, for this device, without touching shared settings', async () => {
    const r = await open('read-aloud');
    act(() => useReadRate.getState().setRate(1));
    await press(r, 'read-speed-1.5');
    expect(useReadRate.getState().rate).toBe(1.5);
    expect(api.setPreferences).not.toHaveBeenCalled();
    act(() => useReadRate.getState().setRate(1));
  });
});

describe('Spoken alerts voice', () => {
  it('says which online hosts lack Kokoro when it is the chosen engine', async () => {
    reportHost('mac', {
      hostName: 'mac',
      voiceLocal: { whisper: true, parakeet: true, kokoro: true },
    });
    reportHost('box', {
      hostName: 'box',
      voiceLocal: { whisper: true, parakeet: true, kokoro: false },
    });
    reportHost(
      'old',
      { hostName: 'old', voiceLocal: { whisper: true, parakeet: true, kokoro: false } },
      false,
    );
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend: 'kokoro' } });
    const r = await open('voice');
    expect(textOf(get(r, 'tts-voice-row'))).toContain(
      'Not installed on box, so alerts from chats there are silent.',
    );
  });

  it('says nothing when every online host has it, or another engine is chosen', async () => {
    reportHost('mac', {
      hostName: 'mac',
      voiceLocal: { whisper: true, parakeet: true, kokoro: true },
    });
    reportHost('box', {
      hostName: 'box',
      voiceLocal: { whisper: true, parakeet: true, kokoro: false },
    });
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, ttsBackend: 'openai' } });
    const r = await open('voice');
    expect(textOf(get(r, 'tts-voice-row'))).not.toContain('Not installed');
  });
});
