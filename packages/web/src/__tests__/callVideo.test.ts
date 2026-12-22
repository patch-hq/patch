import { usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';

const loop = vi.hoisted(() => ({
  onFrame: undefined as ((d: string) => void) | undefined,
  onEnded: undefined as (() => void) | undefined,
  stop: vi.fn(),
}));
vi.mock('../lib/videoCapture.js', () => ({
  openVideoStream: vi.fn(),
  startFrameLoop: vi.fn((o: { onFrame: (d: string) => void; onEnded: () => void }) => {
    loop.onFrame = o.onFrame;
    loop.onEnded = o.onEnded;
    return loop.stop;
  }),
  stopStream: vi.fn((s: { getTracks: () => Array<{ stop: () => void }> }) =>
    s.getTracks().forEach((t) => t.stop()),
  ),
}));

import { openVideoStream, stopStream } from '../lib/videoCapture.js';
import {
  callVideoSupport,
  flipCallCamera,
  startCallVideo,
  stopCallVideo,
  stopCameraWhenHidden,
} from '../lib/callVideo.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { clearCalls, seedCall } from './helpers/calls.js';

const fakeStream = (): MediaStream => {
  const track = { stop: vi.fn() };
  return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
};

function setAgent(provider: 'gemini' | 'openai' | 'elevenlabs' | 'local', openaiModel?: string) {
  const agent = structuredClone(DEFAULT_VOICE_AGENT);
  agent.provider = provider;
  if (openaiModel) agent.setups.openai.model = openaiModel;
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_SHARED_SETTINGS, voiceAgent: agent },
  });
}

describe('video on a call', () => {
  const sent: unknown[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.mocked(openVideoStream).mockReset();
    vi.mocked(openVideoStream).mockImplementation(async () => fakeStream());
    loop.stop.mockClear();
    seedCall('chat-1');
    useVoiceStore.setState({
      session: { sessionId: 'sess-1', send: (f: unknown) => (sent.push(f), true) } as never,
    });
    setAgent('gemini');
  });
  afterEach(() => {
    useVoiceStore.setState({ call: null, session: null });
  });

  it('every call starts with video off', () => {
    expect(useVoiceStore.getState().call?.video).toBeNull();
  });

  it('turning the camera on shows it, tells the host, and sends the frames the loop makes', async () => {
    await startCallVideo('camera');
    expect(useVoiceStore.getState().call?.video).toMatchObject({
      source: 'camera',
      facing: 'user',
    });
    expect(sent).toContainEqual({ type: 'audio.video_state', sessionId: 'sess-1', on: true });
    loop.onFrame!('QUJD');
    expect(sent).toContainEqual({
      type: 'audio.video_frame',
      sessionId: 'sess-1',
      source: 'camera',
      mimeType: 'image/jpeg',
      data: 'QUJD',
    });
  });

  it('turning it off stops the tracks and the loop and tells the host', async () => {
    await startCallVideo('camera');
    const stream = useVoiceStore.getState().call!.video!.stream;
    stopCallVideo();
    expect(loop.stop).toHaveBeenCalled();
    expect(stopStream).toHaveBeenCalledWith(stream);
    expect(useVoiceStore.getState().call?.video).toBeNull();
    expect(sent.at(-1)).toEqual({ type: 'audio.video_state', sessionId: 'sess-1', on: false });
  });

  it('stopping with nothing on sends nothing', () => {
    stopCallVideo();
    expect(sent).toEqual([]);
  });

  it('flips between the front and back camera', async () => {
    await startCallVideo('camera', 'user');
    await flipCallCamera();
    expect(vi.mocked(openVideoStream).mock.calls.at(-1)![1]).toBe('environment');
    expect(useVoiceStore.getState().call?.video?.facing).toBe('environment');
  });

  it('the camera stops when the app goes to the background; a screen share does not', async () => {
    await startCallVideo('screen');
    stopCameraWhenHidden();
    expect(useVoiceStore.getState().call?.video?.source).toBe('screen');
    await startCallVideo('camera');
    stopCameraWhenHidden();
    expect(useVoiceStore.getState().call?.video).toBeNull();
  });

  it('a share the user ends in the browser turns video off', async () => {
    await startCallVideo('screen');
    loop.onEnded!();
    expect(useVoiceStore.getState().call?.video).toBeNull();
  });

  it('a call that ended while the permission prompt was open leaves the camera off', async () => {
    let release!: (s: MediaStream) => void;
    vi.mocked(openVideoStream).mockImplementation(() => new Promise((r) => (release = r)));
    const pending = startCallVideo('camera');
    useVoiceStore.setState({ call: null });
    const stream = fakeStream();
    release(stream);
    await pending;
    expect(stopStream).toHaveBeenCalledWith(stream);
    expect(sent).toEqual([]);
  });

  it('a refused camera rejects and leaves video off', async () => {
    vi.mocked(openVideoStream).mockRejectedValue(new Error('Permission denied'));
    await expect(startCallVideo('camera')).rejects.toThrow('Permission denied');
    expect(useVoiceStore.getState().call?.video).toBeNull();
  });

  describe('which voice agents take it', () => {
    it('Gemini takes a frame a second', () => {
      expect(callVideoSupport()).toEqual({ supported: true, frameIntervalMs: 1000 });
    });
    it('an OpenAI model that takes images takes sparser frames', () => {
      setAgent('openai', 'gpt-realtime-2.1');
      expect(callVideoSupport()).toMatchObject({ supported: true });
    });
    it.each(['elevenlabs', 'local'] as const)(
      '%s says why not, and nothing is opened',
      async (p) => {
        setAgent(p);
        const s = callVideoSupport();
        expect(s.supported).toBe(false);
        await expect(startCallVideo('camera')).rejects.toThrow(/speech only/);
        expect(openVideoStream).not.toHaveBeenCalled();
      },
    );
    it('a direct call says it has no voice agent to see', async () => {
      clearCalls();
      seedCall('chat-1', { kind: 'direct' }, { engines: { hearing: 'Parakeet', voice: 'Kokoro' } });
      await expect(startCallVideo('camera')).rejects.toThrow(/direct call/i);
    });
  });
});
