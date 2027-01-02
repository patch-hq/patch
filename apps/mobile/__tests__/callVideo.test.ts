// lib/callVideo.ts — the phone's camera on a call (spec/07 § Video on a call).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import { useVoiceStore } from '../src/stores/voiceStore';
import { clearCalls, seedCall } from './testUtils/calls';
import { useUiStore } from '../src/stores/uiStore';
import { __emitAppStateChange } from './stubs/react-native';

const h = vi.hoisted(() => ({
  agent: null as unknown,
  permission: true,
  sent: [] as unknown[],
  started: [] as string[],
  onLive: null as (() => void) | null,
}));
vi.mock('../src/lib/preferences', () => ({ voiceAgentOrNull: () => h.agent }));
vi.mock('../src/lib/permissionGate', () => ({ ensurePermission: async () => h.permission }));
vi.mock('../src/lib/voiceCall', () => ({
  sendVideoFrame: (f: unknown) => (h.sent.push(f), true),
  startVoiceCall: (chatId: string, _mode: string, opts: { onLive: () => void }) => {
    h.started.push(chatId);
    h.onLive = opts.onLive;
  },
}));

import {
  callVideoSupport,
  flipCallCamera,
  startCallCamera,
  startVideoCall,
  stopCallVideo,
  toggleCallCamera,
} from '../src/lib/callVideo';
import { toastText } from './helpers/errorTitle';

function agent(provider: 'gemini' | 'openai' | 'elevenlabs' | 'local', openaiModel?: string) {
  const a = structuredClone(DEFAULT_VOICE_AGENT);
  a.provider = provider;
  if (openaiModel) a.setups.openai.model = openaiModel;
  h.agent = a;
}

beforeEach(() => {
  h.sent.length = 0;
  h.started.length = 0;
  h.permission = true;
  agent('gemini');
  useUiStore.setState({ errors: [] });
  clearCalls();
  seedCall('c1');
});

const errors = (): string[] => useUiStore.getState().errors.map((e) => toastText(e));

describe('the camera on a call', () => {
  it('every call starts with the camera off', () => {
    expect(useVoiceStore.getState().callVideo).toBeNull();
  });

  it('turning it on shows the front camera and tells the host', async () => {
    await startCallCamera();
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'front' });
    expect(h.sent).toContainEqual({ type: 'audio.video_state', on: true });
  });

  it('the camera button turns it on, then off, and says why it cannot on an engine with no video', async () => {
    toggleCallCamera();
    await vi.waitFor(() => expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'front' }));
    toggleCallCamera();
    expect(useVoiceStore.getState().callVideo).toBeNull();
    expect(h.sent).toContainEqual({ type: 'audio.video_state', on: false });
    agent('elevenlabs');
    toggleCallCamera();
    expect(useVoiceStore.getState().callVideo).toBeNull();
    expect(errors()).toHaveLength(1);
  });

  it('switches between the front and back camera', async () => {
    await startCallCamera();
    flipCallCamera();
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'back' });
    flipCallCamera();
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'front' });
  });

  it('turning it off tells the host once, and a second stop sends nothing', async () => {
    await startCallCamera();
    h.sent.length = 0;
    stopCallVideo();
    stopCallVideo();
    expect(useVoiceStore.getState().callVideo).toBeNull();
    expect(h.sent).toEqual([{ type: 'audio.video_state', on: false }]);
  });

  it('the camera stops when the app goes to the background', async () => {
    await startCallCamera();
    __emitAppStateChange('background');
    expect(useVoiceStore.getState().callVideo).toBeNull();
    __emitAppStateChange('active');
  });

  it('a camera permission that is not given leaves it off, and says so', async () => {
    h.permission = false;
    await startCallCamera();
    expect(useVoiceStore.getState().callVideo).toBeNull();
    expect(errors().join()).toMatch(/camera permission/i);
  });

  it('a new call starts with it off, and the cost warning cleared', async () => {
    await startCallCamera();
    useVoiceStore.getState().setCallCostWarning({ usd: 1.1, passedUsd: 1 });
    clearCalls();
    seedCall('c1', { callId: 'call-2' });
    expect(useVoiceStore.getState().callVideo).toBeNull();
    expect(useVoiceStore.getState().callCostWarning).toBeNull();
  });

  it('keeps the shut-off notice when a later multiple is passed', () => {
    const s = useVoiceStore.getState();
    s.setCallCostWarning({ usd: 1.9, passedUsd: 1, endsAtUsd: 2 });
    s.setCallCostWarning({ usd: 2.1, passedUsd: 2 });
    expect(useVoiceStore.getState().callCostWarning).toMatchObject({ passedUsd: 2, endsAtUsd: 2 });
  });
});

describe('which voice agents take video', () => {
  it('Gemini does, a frame a second', () => {
    expect(callVideoSupport()).toEqual({ supported: true, frameIntervalMs: 1000 });
  });
  it('an OpenAI model that takes images does', () => {
    agent('openai', 'gpt-realtime-2.1');
    expect(callVideoSupport()).toMatchObject({ supported: true });
  });
  it.each(['elevenlabs', 'local'] as const)(
    '%s says why not and the camera stays off',
    async (p) => {
      agent(p);
      expect(callVideoSupport().supported).toBe(false);
      await startCallCamera();
      expect(useVoiceStore.getState().callVideo).toBeNull();
      expect(errors().join()).toMatch(/speech only/);
    },
  );
  it('a direct call says it has no voice agent to see', async () => {
    useVoiceStore.getState().setCallDirect({
      engines: { hearing: 'x', voice: 'y' },
      status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
    });
    await startCallCamera();
    expect(errors().join()).toMatch(/direct call/i);
  });
});

describe('a video call', () => {
  it('dials a voice agent call and turns the camera on', async () => {
    await startVideoCall('c1');
    expect(h.started).toEqual(['c1']);
    expect(useVoiceStore.getState().callVideo).toBeNull();
    h.onLive?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(useVoiceStore.getState().callVideo).toEqual({ facing: 'front' });
  });
  it('is refused before it dials when the voice agent takes no video', async () => {
    agent('elevenlabs');
    await startVideoCall('c1');
    expect(h.started).toEqual([]);
    expect(errors().join()).toMatch(/speech only/);
  });
});
