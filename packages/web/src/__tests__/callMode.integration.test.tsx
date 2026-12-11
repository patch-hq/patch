// spec/07 § Two kinds of call, end to end through the real call button: with
// the account's call mode `direct`, a call button opens no audio session to the
// host (no voice agent); with `proxy` it opens one. Nothing here is mocked
// between the button and the session opener.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccountKeys } from './presenceHelpers.js';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Composer } from '../components/Composer.js';
import { api } from '../api/rest.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { usePresenceStore, type HostPresence } from '../stores/presenceStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { __setAudioOpenerForTests } from '../lib/callDriver.js';
import { endVoiceCall } from '../lib/voiceController.js';
import type { AudioSession } from '../lib/audioSession.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';
import { clearCalls, fakeHost } from './helpers/calls.js';

// Readiness (which keys a host holds) is its own tested concern, not this one's.
vi.mock('../lib/voiceReadiness.js', async (orig) => ({
  ...(await orig<typeof import('../lib/voiceReadiness.js')>()),
  ensureVoiceReady: () => true,
}));
vi.mock('../lib/callSound.js', () => ({ playCallSound: vi.fn(), syncCallSoundLoop: vi.fn() }));

// jsdom has no microphone; the direct call keeps its line only if one opens.
vi.mock('../lib/voiceRecorder.js', async (orig) => ({
  ...(await orig<typeof import('../lib/voiceRecorder.js')>()),
  startRecording: async () => ({ cancel: () => {}, onPcm: () => {}, onLevel: () => {} }),
}));

const item = (id: string) => ({ id, label: id });
const host = {
  hostId: 'h1',
  online: true,
  accounts: {},
  host: {
    hostName: 'box',
    voiceCatalog: {
      groq: { transcriptionModels: [item('whisper-large-v3-turbo')], at: 1 },
      openai: { speechModels: [item('gpt-4o-mini-tts')], speechVoices: [item('alloy')], at: 1 },
    },
  },
} as unknown as HostPresence;

let opened: string[];

function setMode(callMode: 'proxy' | 'direct'): void {
  usePreferencesStore.setState({
    loaded: true,
    preferences: {
      ...DEFAULT_PREFERENCES,
      ...EXPERIMENTAL_ON,
      callMode,
      directCall: {
        stt: { engine: 'groq', model: 'whisper-large-v3-turbo' },
        tts: { engine: 'openai', model: 'gpt-4o-mini-tts', voice: 'alloy' },
      },
    },
  });
}

function renderComposer(): void {
  render(
    <MemoryRouter>
      <Composer chatId="c1" hostId="h1" onSend={() => {}} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  opened = [];
  fakeHost();
  clearCalls();
  useVoiceStore.setState({ session: null, note: null });
  setAccountKeys({ groq: true, openai: true });
  usePresenceStore.setState({ hosts: { h1: host }, surfaceId: 's1' });
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('h1', true);
  useChatStore.setState({ chats: {}, timelines: {} });
  // jsdom has no Web Audio; the direct call's player needs a context to construct.
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      close = vi.fn(async () => {});
    },
  );
  window.AudioContext = globalThis.AudioContext;
  vi.spyOn(api, 'voiceDirect').mockResolvedValue({ ok: true } as never);
  __setAudioOpenerForTests(async (o) => {
    opened.push(o.chatId);
    return {
      sessionId: 's',
      chatId: o.chatId,
      end: () => {},
      setMuted: () => {},
      isMuted: () => false,
    } as unknown as AudioSession;
  });
});
afterEach(() => {
  endVoiceCall({ silent: true });
  __setAudioOpenerForTests(null);
  usePreferencesStore.setState({ loaded: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup();
});

describe('the call button follows callMode', () => {
  it('direct: pressing Call starts a direct call and opens no audio session', async () => {
    setMode('direct');
    renderComposer();
    fireEvent.click(screen.getByTestId('call-btn'));
    await waitFor(() => expect(useVoiceStore.getState().call?.direct).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(opened).toEqual([]);
    expect(useVoiceStore.getState().call?.mode).toBe('call');
  });

  it('proxy: pressing Call opens a voice agent audio session', async () => {
    setMode('proxy');
    renderComposer();
    fireEvent.click(screen.getByTestId('call-btn'));
    await waitFor(() => expect(opened).toEqual(['c1']));
    expect(useVoiceStore.getState().call?.direct).toBeNull();
  });
});

describe('a direct call that cannot start', () => {
  it('says why, starts nothing, and opens no voice agent session', async () => {
    setMode('direct');
    // Tom's setup: Groq to hear, On device to speak; this device (a browser or a
    // desktop without Kokoro) has no voice of its own.
    usePreferencesStore.setState((s) => ({
      preferences: {
        ...s.preferences,
        directCall: {
          stt: { engine: 'groq', model: 'whisper-large-v3' },
          tts: { engine: 'device' },
        },
      },
    }));
    renderComposer();
    fireEvent.click(screen.getByTestId('call-btn'));
    const { useUiStore } = await import('../stores/uiStore.js');
    await waitFor(() =>
      expect(useUiStore.getState().errors.map((e) => [e.message, e.detail])).toEqual([
        [
          'Can’t call direct',
          expect.stringContaining("Direct calls are set to speak with this device's own voice"),
        ],
      ]),
    );
    expect(useVoiceStore.getState().call).toBeNull();
    expect(opened).toEqual([]);
  });
});
