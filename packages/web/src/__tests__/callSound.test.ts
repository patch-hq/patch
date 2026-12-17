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
import {
  CALL_SOUNDS,
  CALL_SOUND_NAMES,
  CALL_SOUND_RENDER_GAIN,
  RECONNECTING_EVERY_S,
  renderCallSound,
} from '../lib/callSoundSynth.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

vi.unmock('../lib/callSound.js');

// A recording stand-in for WebAudio: enough of the node graph to see which
// notes a sound schedules and when.
function fakeAudio() {
  const notes: Array<{ hz: number; type: string; at: number }> = [];
  const renders = { count: 0 };
  const gains: Array<{ gain: { value: number } }> = [];
  const sources: Array<{
    loop: boolean;
    connect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  });
  class Base {
    currentTime = 0;
    sampleRate = 22050;
    state = 'running';
    destination = {};
    createGain() {
      const g = { gain: param(), connect: (n: unknown) => n };
      gains.push(g);
      return g;
    }
    createOscillator() {
      const o = {
        type: 'sine',
        frequency: {
          ...param(),
          setValueAtTime: (hz: number) => {
            o._hz = hz;
          },
        },
        _hz: 0,
        connect: (n: unknown) => n,
        start: (at: number) => notes.push({ hz: o._hz, type: o.type, at }),
        stop: vi.fn(),
      };
      return o;
    }
  }
  class FakeCtx extends Base {
    resume = vi.fn(async () => undefined);
    createBufferSource() {
      const s = { buffer: null, loop: false, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
      sources.push(s);
      return s;
    }
  }
  class FakeOffline extends Base {
    constructor(
      _ch: number,
      public length: number,
      sr: number,
    ) {
      super();
      this.sampleRate = sr;
    }
    startRendering() {
      renders.count++;
      const samples = new Float32Array(this.length).fill(0.1);
      return Promise.resolve({
        length: this.length,
        getChannelData: () => samples,
      } as unknown as AudioBuffer);
    }
  }
  return {
    FakeCtx,
    FakeOffline,
    notes,
    sources,
    gains,
    get renders() {
      return renders.count;
    },
  };
}

describe('call sound volume', () => {
  afterEach(() => {
    __resetCallSoundForTests();
    vi.unstubAllGlobals();
    usePreferencesStore.setState((s) => ({
      preferences: { ...s.preferences, callSoundVolume: 33 },
    }));
  });

  it('renders every sound at the loudest level the setting allows', async () => {
    const a = fakeAudio();
    const buffer = await renderCallSound('connected', 22050, a.FakeOffline as never);
    expect(
      buffer.getChannelData(0).every((v) => v === Math.fround(0.1 * CALL_SOUND_RENDER_GAIN)),
    ).toBe(true);
  });

  it('plays every sound, looping or not, through one gain that follows the setting', async () => {
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    vi.stubGlobal('OfflineAudioContext', a.FakeOffline);
    usePreferencesStore.setState((s) => ({
      preferences: { ...s.preferences, callSoundVolume: 50 },
    }));
    await warmCallSounds();
    playCallSound('connected');
    startCallSoundLoop('connecting');
    const master = a.gains[0]!;
    expect(a.sources.every((src) => src.connect.mock.calls[0]![0] === master)).toBe(true);
    expect(master.gain.value).toBe(0.5);
    usePreferencesStore.setState((s) => ({
      preferences: { ...s.preferences, callSoundVolume: 0 },
    }));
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

  it('draws the designed picks: connected rises, ended falls, passed to agent is one soft low note', () => {
    const a = fakeAudio();
    const notesOf = (name: keyof typeof CALL_SOUNDS): number[] => {
      a.notes.length = 0;
      CALL_SOUNDS[name].draw(new a.FakeOffline(1, 1, 22050) as unknown as BaseAudioContext, 0);
      return a.notes.map((n) => n.hz);
    };
    expect(notesOf('connected')).toEqual([523.25, 783.99]);
    expect(notesOf('reconnected')).toEqual(notesOf('connected'));
    expect(notesOf('ended')).toEqual([783.99, 659.25, 523.25]);
    expect(notesOf('passed-to-agent')).toEqual([196]);
    expect(notesOf('paused')).toEqual([659.25, 523.25]);
    expect(notesOf('failed')).toEqual([587.33, 493.88]);
    // A provider's session limit: a soft rising fourth, unlike the connected sound.
    expect(notesOf('switched')).toEqual([440, 587.33]);
  });

  it('the agent-working cue is one slow, low, soft pulse every few seconds', () => {
    const a = fakeAudio();
    const len = CALL_SOUNDS['agent-working'].draw(
      new a.FakeOffline(1, 1, 22050) as unknown as BaseAudioContext,
      0,
    );
    // One swell per cycle, nothing high, nothing repeating faster than every few seconds.
    expect(len).toBeGreaterThanOrEqual(4);
    expect(a.notes.every((n) => n.at === 0 && n.type === 'sine' && n.hz <= 400)).toBe(true);
    expect(CALL_SOUNDS['agent-working'].loop).toBe(true);
  });

  it('passed-to-agent is one G3 swell at a clearly audible gain, the working pulse stays much softer', () => {
    const peaks: Record<string, number[]> = {};
    const draw = (name: 'passed-to-agent' | 'agent-working'): number[] => {
      const peak: number[] = [];
      const ctx = {
        destination: {},
        createOscillator: () => ({
          type: 'sine',
          frequency: { setValueAtTime: () => undefined },
          connect: (n: unknown) => n,
          start: () => undefined,
          stop: () => undefined,
        }),
        createGain: () => ({
          gain: {
            setValueAtTime: () => undefined,
            exponentialRampToValueAtTime: (v: number) => peak.push(v),
          },
          connect: (n: unknown) => n,
        }),
      };
      CALL_SOUNDS[name].draw(ctx as unknown as BaseAudioContext, 0);
      return (peaks[name] = peak);
    };
    const passed = Math.max(...draw('passed-to-agent'));
    const working = Math.max(...draw('agent-working'));
    expect(passed).toBeCloseTo(0.12, 5);
    expect(working).toBeLessThan(0.03);
  });

  it('every sound fits inside the length it reports, so a loop never cuts a note', () => {
    const a = fakeAudio();
    for (const name of CALL_SOUND_NAMES) {
      a.notes.length = 0;
      const ctx = new a.FakeOffline(1, 1, 22050);
      const len = CALL_SOUNDS[name].draw(ctx as unknown as BaseAudioContext, 0);
      expect(len).toBeGreaterThan(0);
      expect(Math.max(...a.notes.map((n) => n.at))).toBeLessThan(len);
    }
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
