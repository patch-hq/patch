import { usePreferencesStore, requirePreferences } from '@patch/client';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  syncCallSoundLoop,
  __resetCallSoundForTests,
  playCallSound,
  playingCallSoundLoops,
  startCallSoundLoop,
  stopCallSoundLoop,
  warmCallSounds,
} from '../lib/callSound.js';
import { CALL_SOUND_NAMES, RECONNECTING_EVERY_S } from '../lib/callSoundSynth.js';
import { fakeAudio } from './fakeAudio.js';

vi.unmock('../lib/callSound.js');

describe('call sound volume', () => {
  afterEach(() => {
    __resetCallSoundForTests();
    vi.unstubAllGlobals();
    usePreferencesStore.setState({
      preferences: { ...requirePreferences(), callSoundVolume: 33 },
    });
  });

  it('plays every sound, looping or not, through one gain that follows the setting', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    usePreferencesStore.setState({
      preferences: { ...requirePreferences(), callSoundVolume: 50 },
    });
    await warmCallSounds();
    playCallSound('connected');
    startCallSoundLoop('connecting');
    const master = a.gains[0]!;
    expect(a.sources.every((src) => src.connect.mock.calls[0]![0] === master)).toBe(true);
    expect(master.gain.value).toBe(0.5);
    usePreferencesStore.setState({
      preferences: { ...requirePreferences(), callSoundVolume: 0 },
    });
    expect(master.gain.value).toBe(0);
  });
});

describe('call sounds', () => {
  afterEach(() => {
    __resetCallSoundForTests();
    vi.unstubAllGlobals();
  });

  it('plays each sound from a buffer rendered once at the output rate', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    await warmCallSounds();
    playCallSound('connected');
    playCallSound('connected');
    expect(a.sources).toHaveLength(2);
    expect(a.sources.every((s) => !s.loop && s.start.mock.calls.length === 1)).toBe(true);
    // Connected is 0.5 s long.
    expect((a.sources[0] as unknown as { buffer: { length: number } }).buffer.length).toBe(
      Math.ceil(0.5 * 22050),
    );
    // Every sound was rendered once, at warm-up; playing rendered nothing more.
    expect(a.renders).toBe(CALL_SOUND_NAMES.length);
  });

  it('a looping sound is rendered once and looped until it is stopped', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    await warmCallSounds();
    startCallSoundLoop('reconnecting');
    startCallSoundLoop('reconnecting');
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]?.loop).toBe(true);
    // One cycle is one tone and its quiet: it repeats every 5 s, a reminder, not a constant sound.
    expect(RECONNECTING_EVERY_S).toBe(5);
    expect((a.sources[0] as unknown as { buffer: { length: number } }).buffer.length).toBe(
      Math.ceil(RECONNECTING_EVERY_S * 22050),
    );
    expect(playingCallSoundLoops()).toEqual(['reconnecting']);
    stopCallSoundLoop('reconnecting');
    expect(a.sources[0]?.stop).toHaveBeenCalled();
    expect(playingCallSoundLoops()).toEqual([]);
  });

  it('the connecting loop starts in the same task as the call, before any await', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    await warmCallSounds();
    syncCallSoundLoop('connecting', true);
    // No microtask or timer has run: the source is already started.
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]?.loop).toBe(true);
    expect(a.sources[0]?.start).toHaveBeenCalledTimes(1);
  });

  it('a sound not warmed at app start fails loudly rather than playing late', () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    expect(() => startCallSoundLoop('connecting')).toThrow(/not warmed/);
    expect(playingCallSoundLoops()).toEqual([]);
  });

  it('wakes a suspended output, and syncs a loop on and off', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    await warmCallSounds();
    syncCallSoundLoop('agent-working', true);
    expect(playingCallSoundLoops()).toEqual(['agent-working']);
    syncCallSoundLoop('agent-working', false);
    syncCallSoundLoop('agent-working', false);
    expect(playingCallSoundLoops()).toEqual([]);
    // Left ringing: the reset between tests stops it.
    startCallSoundLoop('agent-calling');
  });

  it('a sound that cannot render fails the warm-up loudly', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    class Broken extends a.FakeOffline {
      override startRendering(): Promise<AudioBuffer> {
        return Promise.reject(new Error('no renderer'));
      }
    }
    vi.stubGlobal('OfflineAudioContext', Broken);
    await expect(warmCallSounds()).rejects.toThrow('no renderer');
  });

  it('wakes an output the browser suspended, and says so if it will not wake', async () => {
    const a = fakeAudio();
    class Suspended extends a.FakeCtx {
      override state = 'suspended';
      override resume = vi.fn(() => Promise.reject(new Error('needs a gesture')));
    }
    vi.stubGlobal('AudioContext', Suspended);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await warmCallSounds();
    playCallSound('ended');
    await new Promise((r) => setTimeout(r, 0));
    expect(err).toHaveBeenCalledWith(expect.stringContaining('needs a gesture'));
    err.mockRestore();
  });

  it('says so, loudly, when the browser cannot play a sound', async () => {
    vi.stubGlobal('AudioContext', undefined);
    await expect(warmCallSounds()).rejects.toThrow('no AudioContext');
  });

  it('a press during the app-start render plays as soon as it lands, and a stop before then cancels it', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    const warm = warmCallSounds();
    startCallSoundLoop('connecting');
    startCallSoundLoop('reconnecting');
    stopCallSoundLoop('reconnecting');
    expect(playingCallSoundLoops()).toEqual(['connecting']);
    expect(a.sources).toHaveLength(0);
    await warm;
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]!.loop).toBe(true);
    expect(playingCallSoundLoops()).toEqual(['connecting']);
  });

  it('still says so, loudly, when the sounds were never warmed', () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    expect(() => playCallSound('connected')).toThrow('was not warmed at app start');
  });
});
