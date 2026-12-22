import { vi } from 'vitest';

// A recording stand-in for WebAudio: enough of the node graph to see which
// notes a sound schedules and when.
export function fakeAudio() {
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
    close = vi.fn(async () => undefined);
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
