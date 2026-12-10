// spec/07 § Readiness — a voice feature is checked when the user engages with
// it. A gap is an invitation with a one-step fix, never a red failure.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ReachSwitch } from '../components/ReachSwitch.js';
import { __setAudioOpenerForTests } from '../lib/callDriver.js';
import { startVoiceCall } from '../lib/voiceController.js';
import { __setSpeakOpenerForTests, speakInterrupt } from '../lib/speakInterrupt.js';
import { setAppNavigate } from '../lib/appNavigate.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { clearHosts, reportHost } from './presenceHelpers.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { clearCalls } from './helpers/calls.js';

const READY_KEYS = { gemini: true, openai: true, groq: true, elevenlabs: true, deepgram: true };

function host(over: Parameters<typeof reportHost>[1] = {}): void {
  reportHost('h1', { hostName: 'the Mac', ...over });
  usePresenceStore.getState().setHostOnline('h1', true);
}

describe('voice readiness is checked when the user engages', () => {
  beforeEach(() => {
    useFeatureSetupStore.getState().close();
    clearHosts();
    useUiStore.setState({ errors: [] });
    clearCalls();
    usePreferencesStore.setState({ loaded: true });
  });

  it('turning on Auto-notify with no usable speech voice opens the setup window, not an error', () => {
    host({ voiceLocal: { whisper: true, parakeet: true, kokoro: false } });
    const update = vi.fn().mockResolvedValue(undefined);
    usePreferencesStore.setState({ update } as never);
    const navigate = vi.fn();
    setAppNavigate(navigate);
    render(
      <MemoryRouter>
        <ReachSwitch />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('reach-switch'));
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useFeatureSetupStore.getState().request).toMatchObject({ feature: 'readAloud' });
    setAppNavigate(navigate);
    expect(update).not.toHaveBeenCalled();
  });

  it('turning on Auto-notify needs no speech to text', () => {
    host({
      voiceKeys: { ...READY_KEYS, groq: false },
      voiceLocal: { whisper: false, parakeet: false, kokoro: true },
    });
    const update = vi.fn().mockResolvedValue(undefined);
    usePreferencesStore.setState({ update } as never);
    render(
      <MemoryRouter>
        <ReachSwitch />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('reach-switch'));
    expect(useUiStore.getState().errors).toEqual([]);
    expect(update).toHaveBeenCalledWith({ reach: 'auto-notify' });
  });

  it('starting a call with a missing provider key invites setup before dialling', async () => {
    host({ voiceKeys: { ...READY_KEYS, gemini: false, openai: false } });
    useChatStore.setState((s) => ({
      chats: { ...s.chats, c1: { ...(s.chats['c1'] ?? {}), hostId: 'h1' } as never },
    }));
    const opener = vi.fn();
    __setAudioOpenerForTests(opener as never);
    await startVoiceCall('c1');
    expect(opener).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().call).toBeNull();
    expect(useUiStore.getState().errors).toEqual([]);
    const req = useFeatureSetupStore.getState().request;
    expect(req).toMatchObject({ feature: 'calls' });
    expect(req?.gap?.message).toMatch(/^Calls need an? (Gemini|OpenAI) key\.$/);
  });

  it('a spoken alert that cannot be spoken is an invitation, not "failed, try again"', async () => {
    host({ voiceLocal: { whisper: true, parakeet: true, kokoro: false } });
    const opener = vi.fn();
    __setSpeakOpenerForTests(opener as never);
    await speakInterrupt('call1', 'c1', 'The build finished.');
    expect(opener).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors).toEqual([]);
    expect(useFeatureSetupStore.getState().request).toMatchObject({ feature: 'readAloud' });
    __setSpeakOpenerForTests(null);
  });
});
