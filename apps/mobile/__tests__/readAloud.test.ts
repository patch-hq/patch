// The phone's clip player and its speed. What the store does with a clip (splitting, fetching
// ahead, stale requests) is tested with the store, in packages/client.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as VideoStub from './stubs/expo-video';
import { api, usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

const fs = vi.hoisted(() => ({
  files: new Set<string>(),
  /** While set, a write waits for this to be called. */
  held: null as null | { finish: () => void },
}));
vi.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64' },
  writeAsStringAsync: async (uri: string) => {
    fs.files.add(uri);
    const held = fs.held;
    if (held) await new Promise<void>((r) => (held.finish = r));
  },
  deleteAsync: async (uri: string) => {
    fs.files.delete(uri);
  },
}));

import { createPhonePlayer, useReadAloud } from '../src/lib/readAloud';
import { useReadRate } from '../src/lib/readRate';
import { useUiStore } from '../src/stores/uiStore';

const video = VideoStub as unknown as typeof VideoStub;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const wav = (): ArrayBuffer => new Uint8Array([1, 2, 3, 4]).buffer;
const toasts = (): string => JSON.stringify(useUiStore.getState());

beforeEach(() => {
  video.__resetVideo();
  fs.files.clear();
  fs.held = null;
  vi.restoreAllMocks();
  useReadAloud.setState({ speaking: null, loading: false, readAll: false });
  useReadRate.setState({ rate: 1 });
  useUiStore.setState({ errors: [] } as never);
});

describe('the phone player', () => {
  it('plays a clip as a media session, and is settled and cleaned up when it ends', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    useReadAloud.getState().speak('chat1:4', 'hello');
    await flush();
    const [p] = video.__players();
    expect(p?.playing).toBe(true);
    expect(p?.showNowPlayingNotification).toBe(true);
    expect(p?.staysActiveInBackground).toBe(true);
    expect(p?.preservesPitch).toBe(true);
    expect(fs.files.size).toBe(1);
    p?.emit('playToEnd');
    await flush();
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(p?.released).toBe(true);
    expect(fs.files.size).toBe(0);
  });

  it('plays every clip of a message in one media session, keeping only the clip playing', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    const long = `${'a'.repeat(140)}. ${'b'.repeat(140)}.`;
    useReadAloud.getState().speak('chat1:4', long);
    await flush();
    const [p] = video.__players();
    const first = p?.uri;
    p?.emit('playToEnd');
    await flush();
    expect(video.__players()).toHaveLength(1);
    expect(p?.uri).not.toBe(first);
    expect(p).toMatchObject({ playing: true, released: false });
    expect([...fs.files]).toEqual([p?.uri]);
    p?.emit('playToEnd');
    await flush();
    expect(p?.released).toBe(true);
    expect(fs.files.size).toBe(0);
  });

  it('a clip that cannot play rejects, and the store says so', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    video.__players()[0]?.emit('statusChange', { status: 'error', error: { message: 'bad wav' } });
    await flush();
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(toasts()).toContain('Read aloud failed');
    expect(toasts()).toContain('bad wav');
    expect(fs.files.size).toBe(0);
  });

  it('stopping while the clip is still being fetched plays nothing', async () => {
    let arrive: (b: ArrayBuffer) => void = () => {};
    vi.spyOn(api, 'ttsClip').mockReturnValue(new Promise((r) => (arrive = r)));
    useReadAloud.getState().speak('a:1', 'hello');
    useReadAloud.getState().stop();
    arrive(wav());
    await flush();
    expect(video.__players()).toHaveLength(0);
    expect(fs.files.size).toBe(0);
  });

  it('stopping while the file is being written leaves no player and no file', async () => {
    const held = { finish: () => {} };
    fs.held = held;
    const player = createPhonePlayer();
    void player.play(wav());
    await flush();
    expect(fs.files.size).toBe(1);
    player.stop();
    held.finish();
    await flush();
    expect(video.__players()).toHaveLength(0);
    expect(fs.files.size).toBe(0);
  });

  it('a host failure is shown, not swallowed', async () => {
    vi.spyOn(api, 'ttsClip').mockRejectedValue(new Error('voice engine is not ready'));
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    expect(toasts()).toContain('voice engine is not ready');
  });
});

describe('the speed', () => {
  it('is kept for the device and applies to a clip already playing', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    useReadRate.getState().setRate(1.25);
    expect(video.__players()[0]?.playbackRate).toBe(1.25);
    expect(useReadRate.getState().rate).toBe(1.25);
  });

  it('refuses a speed it does not offer', () => {
    expect(() => useReadRate.getState().setRate(3)).toThrow('unknown read-aloud speed: 3');
  });
});

describe('switching off', () => {
  const setFeature = (on: boolean): void =>
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: on },
    });

  it('stops what is playing when the feature is turned off', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    setFeature(true);
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    setFeature(false);
    expect(useReadAloud.getState().speaking).toBeNull();
    expect(video.__players()[0]?.released).toBe(true);
  });

  it('leaves it playing while the feature stays on', async () => {
    vi.spyOn(api, 'ttsClip').mockResolvedValue(wav());
    setFeature(true);
    useReadAloud.getState().speak('a:1', 'hello');
    await flush();
    setFeature(true);
    expect(useReadAloud.getState().speaking).toBe('a:1');
  });
});
