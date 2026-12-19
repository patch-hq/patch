// lib/voiceEngine.ts + the voice-config half of lib/preferences.ts.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DEFAULT_VOICE_AGENT, DEFAULT_VOICE_CONFIG, type VoiceConfig } from '@patch/wire/audio';

const { settingsMock } = vi.hoisted(() => ({ settingsMock: vi.fn() }));
vi.mock('../src/api/rest', () => ({ api: { settings: settingsMock } }));

import { callEngineLabel } from '../src/lib/voiceEngine';
import {
  __resetPreferences,
  loadPreferences,
  voiceAgentOrNull,
  voiceConfigOrNull,
  addressWordOrNull,
} from '../src/lib/preferences';
import { useSettingsStore } from '../src/stores/settingsStore';
import type { SettingsResponse } from '../src/api/rest';

const cfg = (over: Partial<VoiceConfig>): VoiceConfig => ({ ...DEFAULT_VOICE_CONFIG, ...over });

describe('callEngineLabel', () => {
  it('names the voice agent provider and its model', () => {
    expect(callEngineLabel(DEFAULT_VOICE_AGENT)).toBe(
      'Gemini · gemini-2.5-flash-native-audio-preview-12-2025',
    );
    expect(callEngineLabel({ ...DEFAULT_VOICE_AGENT, provider: 'openai' })).toBe(
      'OpenAI · gpt-realtime-2.1-mini',
    );
  });
  it('names nothing before the setup has loaded, or with no model chosen', () => {
    expect(callEngineLabel(null)).toBeNull();
    expect(
      callEngineLabel({
        ...DEFAULT_VOICE_AGENT,
        setups: { ...DEFAULT_VOICE_AGENT.setups, gemini: { sound: {} } },
      }),
    ).toBeNull();
  });
});

describe('voiceConfigOrNull', () => {
  beforeEach(() => {
    __resetPreferences();
    useSettingsStore.setState({ data: null, error: null });
  });
  it('null until loaded; the boot read; then a Settings load wins', async () => {
    expect(voiceConfigOrNull()).toBeNull();
    const boot = cfg({ speechToText: 'parakeet' });
    const agent = { ...DEFAULT_VOICE_AGENT, provider: 'elevenlabs' as const };
    settingsMock.mockResolvedValueOnce({
      preferences: { addressWord: 'patch', voiceConfig: boot, voiceAgent: agent },
    });
    await loadPreferences();
    expect(voiceConfigOrNull()).toEqual(boot);
    expect(voiceAgentOrNull()).toEqual(agent);
    expect(addressWordOrNull()).toBe('patch');
    const later = cfg({ dictation: { phone: 'deepgram', computer: 'whisper', tidy: true } });
    useSettingsStore.setState({
      data: {
        preferences: { addressWord: 'hey', voiceConfig: later },
      } as unknown as SettingsResponse,
    });
    expect(voiceConfigOrNull()).toEqual(later);
  });
  it('a response with no preferences is an error, not a default', async () => {
    settingsMock.mockResolvedValueOnce({});
    await expect(loadPreferences()).rejects.toThrow(/no account preferences/);
    expect(voiceConfigOrNull()).toBeNull();
  });
});
