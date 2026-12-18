// lib/callSounds.ts — the call's own sounds (spec/07 § Call sounds), played by
// the native PatchCallSounds module as call signalling that takes no audio
// focus, so the call taking its own focus cannot stop them.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Image, NativeModules, Platform } from 'react-native';

vi.mock('../src/lib/callSoundAssets', () => ({
  CALL_SOUND_ASSETS: {
    connecting: 1,
    connected: 2,
    'passed-to-agent': 3,
    reconnecting: 4,
    reconnected: 5,
    paused: 6,
    ended: 7,
    'agent-calling': 8,
    'agent-working': 9,
    switched: 11,
    failed: 10,
  },
}));

import {
  playCallSound,
  playingCallSoundLoops,
  preloadCallSounds,
  startCallSoundLoop,
  stopCallSoundLoop,
  syncCallSoundLoop,
} from '../src/lib/callSounds';
import { useUiStore } from '../src/stores/uiStore';
import { useSettingsStore } from '../src/stores/settingsStore';

const withVolume = (callSoundVolume: number): void =>
  useSettingsStore.setState({ data: { preferences: { callSoundVolume } } } as never);

const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

const native = {
  preload: vi.fn(async (_name: string, _uri: string, _loop: boolean) => undefined),
  start: vi.fn(async (_name: string) => undefined),
  stop: vi.fn(async (_name: string) => undefined),
  setVolume: vi.fn(async (_volume: number) => undefined),
};

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe('call sounds', () => {
  beforeEach(async () => {
    Platform.OS = 'android';
    NativeModules['PatchCallSounds'] = native;
    // Metro's asset ids resolve to the bundled file: here, a raw resource name.
    (
      Image as unknown as { resolveAssetSource: (id: number) => { uri: string } }
    ).resolveAssetSource = (id) => ({ uri: `call_sound_${id}` });
    for (const name of playingCallSoundLoops()) await stopCallSoundLoop(name);
    vi.clearAllMocks();
    useUiStore.setState({ errors: [] });
  });

  it('preloads every sound from its own bundled file at app start, loops marked', async () => {
    await preloadCallSounds();
    expect(native.preload).toHaveBeenCalledTimes(11);
    expect(native.preload).toHaveBeenCalledWith('reconnected', 'call_sound_5', false);
    expect(native.preload).toHaveBeenCalledWith('connecting', 'call_sound_1', true);
    expect(native.preload).toHaveBeenCalledWith('agent-working', 'call_sound_9', true);
    expect(native.preload).toHaveBeenCalledWith('switched', 'call_sound_11', false);
  });

  it('holds the native player at the call sound volume setting, now and when it changes', async () => {
    withVolume(50);
    await preloadCallSounds();
    expect(native.setVolume).toHaveBeenLastCalledWith(0.5);
    withVolume(0);
    expect(native.setVolume).toHaveBeenLastCalledWith(0);
  });

  it('starting the connecting loop reaches the native player in the same tick', () => {
    syncCallSoundLoop('connecting', true);
    // No await has run: the native start is already requested, with nothing to load first.
    expect(native.start).toHaveBeenCalledWith('connecting');
    expect(native.preload).not.toHaveBeenCalled();
  });

  it('plays a one-off sound by name', async () => {
    await playCallSound('reconnected');
    expect(native.start).toHaveBeenCalledWith('reconnected');
  });

  it('a sound that cannot play says so', async () => {
    native.start.mockRejectedValueOnce(new Error('no output'));
    await playCallSound('ended');
    expect(logged).toHaveBeenCalledWith('call sound:', 'no output');
  });

  it('loops a looping sound once, however often it is started, until it is stopped', async () => {
    await startCallSoundLoop('reconnecting');
    await startCallSoundLoop('reconnecting');
    expect(native.start).toHaveBeenCalledTimes(1);
    expect(native.start).toHaveBeenCalledWith('reconnecting');
    expect(playingCallSoundLoops()).toEqual(['reconnecting']);
    await stopCallSoundLoop('reconnecting');
    expect(native.stop).toHaveBeenCalledWith('reconnecting');
    expect(playingCallSoundLoops()).toEqual([]);
    await stopCallSoundLoop('reconnecting');
    expect(native.stop).toHaveBeenCalledTimes(1);
  });

  it('a loop stopped while it is still starting is stopped natively after its start', async () => {
    syncCallSoundLoop('connecting', true);
    syncCallSoundLoop('connecting', false);
    await flush();
    expect(native.start.mock.invocationCallOrder[0]!).toBeLessThan(
      native.stop.mock.invocationCallOrder[0]!,
    );
    expect(playingCallSoundLoops()).toEqual([]);
  });

  it('a loop that cannot start says so and can be started again', async () => {
    native.start.mockRejectedValueOnce(new Error('busy'));
    await startCallSoundLoop('agent-calling');
    expect(logged).toHaveBeenCalledWith('call sound:', 'busy');
    expect(playingCallSoundLoops()).toEqual([]);
    await startCallSoundLoop('agent-calling');
    expect(playingCallSoundLoops()).toEqual(['agent-calling']);
  });

  it('a failed start after the loop was replaced leaves the new one alone', async () => {
    let reject: (e: Error) => void = () => undefined;
    native.start.mockImplementationOnce(
      () => new Promise((_res, rej) => (reject = rej as (e: Error) => void)),
    );
    const first = startCallSoundLoop('agent-working');
    await stopCallSoundLoop('agent-working');
    await startCallSoundLoop('agent-working');
    reject(new Error('late'));
    await first;
    expect(playingCallSoundLoops()).toEqual(['agent-working']);
  });

  it('a loop that will not stop says so', async () => {
    await startCallSoundLoop('connecting');
    native.stop.mockRejectedValueOnce(new Error('gone'));
    await stopCallSoundLoop('connecting');
    expect(logged).toHaveBeenCalledWith('call sound:', 'gone');
  });

  it('there are no call sounds without the native module (NO FALLBACK)', async () => {
    delete NativeModules['PatchCallSounds'];
    await playCallSound('connected');
    expect(logged).toHaveBeenCalledWith(
      'call sound:',
      expect.stringContaining('PatchCallSounds native module missing'),
    );
  });
});

describe('call sound lengths', () => {
  it('CUE_MS matches each bundled file, so the route is not released under a sound', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { CUE_MS } = await import('../src/lib/callSounds');
    for (const [cue, ms] of Object.entries(CUE_MS)) {
      const wav = readFileSync(
        join(__dirname, '..', 'assets', 'sounds', `call_${cue.replace(/-/g, '_')}.wav`),
      );
      const byteRate = wav.readUInt32LE(28);
      let off = 12;
      while (wav.toString('ascii', off, off + 4) !== 'data') off += 8 + wav.readUInt32LE(off + 4);
      const lengthMs = (wav.readUInt32LE(off + 4) / byteRate) * 1000;
      expect(Math.abs(lengthMs - ms), cue).toBeLessThan(10);
    }
  });
});
