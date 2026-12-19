// spec/07 § The call's audio devices — the lists, what the call is on, switching it live and
// following devices as they come and go.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chooseCallInput,
  chooseCallOutput,
  registerCallSink,
  useCallAudio,
  watchCallDevices,
} from '../lib/callAudio.js';
import { getCallMicDeviceId } from '../lib/micDevice.js';
import { useMicCapture } from '../lib/micCapture.js';
import { createFakeMic, type FakeMic } from './helpers/fakeMic.js';

type Dev = Partial<MediaDeviceInfo> & { kind: MediaDeviceKind; deviceId: string };

function fakeMedia(initial: Dev[]) {
  let list = initial;
  const listeners = new Set<() => void>();
  return {
    media: {
      enumerateDevices: async () =>
        list.map((d) => ({ label: '', groupId: '', ...d }) as MediaDeviceInfo),
      addEventListener: (_: string, l: () => void) => void listeners.add(l),
      removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
    } as unknown as MediaDevices,
    set(next: Dev[]) {
      list = next;
      for (const l of [...listeners]) l();
    },
  };
}

const builtIn: Dev[] = [
  { kind: 'audioinput', deviceId: 'default', groupId: 'g1', label: 'Default - MacBook Mic' },
  { kind: 'audioinput', deviceId: 'mic-mac', groupId: 'g1', label: 'MacBook Mic' },
  { kind: 'audiooutput', deviceId: 'default', groupId: 'g1', label: 'Default - MacBook Speakers' },
  { kind: 'audiooutput', deviceId: 'spk-mac', groupId: 'g1', label: 'MacBook Speakers' },
];
const headset: Dev[] = [
  { kind: 'audioinput', deviceId: 'mic-bt', groupId: 'g2', label: 'Buds Mic' },
  { kind: 'audiooutput', deviceId: 'spk-bt', groupId: 'g2', label: 'Buds' },
];

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('call audio devices', () => {
  let mic: FakeMic;
  let stop: () => void = () => {};
  const offs: (() => void)[] = [];
  const sink = (s: unknown): (() => void) => {
    const off = registerCallSink(s as AudioContext);
    offs.push(off);
    return off;
  };
  beforeEach(() => {
    mic = createFakeMic();
    useMicCapture(mic);
  });
  afterEach(() => {
    for (const off of offs.splice(0)) off();
    stop();
    useMicCapture(null);
  });

  it('lists the real devices (not the virtual defaults) and lights what the call is on', async () => {
    mic.device = { deviceId: 'default', label: 'Default - MacBook Mic' };
    const f = fakeMedia(builtIn);
    stop = watchCallDevices(f.media);
    await settle();
    const s = useCallAudio.getState();
    expect(s.inputs.map((d) => d.id)).toEqual(['mic-mac']);
    expect(s.outputs.map((d) => d.id)).toEqual(['spk-mac']);
    expect(s.inputId).toBe('mic-mac');
    expect(s.outputId).toBe('spk-mac');
  });

  it('follows a headset arriving: it is listed, and the call stays where it was', async () => {
    const f = fakeMedia(builtIn);
    stop = watchCallDevices(f.media);
    await settle();
    f.set([...builtIn, ...headset]);
    await settle();
    expect(useCallAudio.getState().outputs.map((d) => d.id)).toEqual(['spk-mac', 'spk-bt']);
    expect(useCallAudio.getState().outputId).toBe('spk-mac');
  });

  it('moves every sound of the call to the chosen output and lights it', async () => {
    const f = fakeMedia([...builtIn, ...headset]);
    stop = watchCallDevices(f.media);
    const a = { setSinkId: vi.fn().mockResolvedValue(undefined) };
    const b = { setSinkId: vi.fn().mockResolvedValue(undefined) };
    const offA = sink(a);
    sink(b);
    await chooseCallOutput('spk-bt');
    expect(a.setSinkId).toHaveBeenCalledWith('spk-bt');
    expect(b.setSinkId).toHaveBeenCalledWith('spk-bt');
    expect(useCallAudio.getState().outputId).toBe('spk-bt');
    // A sound that starts later is put on it too.
    offA();
    const c = { setSinkId: vi.fn().mockResolvedValue(undefined) };
    sink(c);
    expect(c.setSinkId).toHaveBeenCalledWith('spk-bt');
  });

  it('leaves the call where it was, and says why, when the browser refuses an output', async () => {
    const f = fakeMedia([...builtIn, ...headset]);
    stop = watchCallDevices(f.media);
    sink({
      setSinkId: vi.fn(async (id: string) => {
        if (id === 'spk-bt') throw new Error('NotAllowedError');
      }),
    });
    await expect(chooseCallOutput('spk-bt')).rejects.toThrow(/NotAllowedError/);
    await settle();
    expect(useCallAudio.getState().outputId).toBe('spk-mac');
  });

  it('goes back to the system default when the chosen output is unplugged', async () => {
    const f = fakeMedia([...builtIn, ...headset]);
    stop = watchCallDevices(f.media);
    const spy = { setSinkId: vi.fn().mockResolvedValue(undefined) };
    sink(spy);
    await chooseCallOutput('spk-bt');
    f.set(builtIn);
    await settle();
    expect(spy.setSinkId).toHaveBeenLastCalledWith('');
    expect(useCallAudio.getState().outputId).toBe('spk-mac');
  });

  it('moves the microphone by reopening it on the chosen device, and forgets it when the call ends', async () => {
    const f = fakeMedia([...builtIn, ...headset]);
    stop = watchCallDevices(f.media);
    mic.device = { deviceId: 'mic-bt', label: 'Buds Mic' };
    await chooseCallInput('mic-bt');
    expect(mic.restarts).toBe(1);
    expect(getCallMicDeviceId()).toBe('mic-bt');
    expect(useCallAudio.getState().inputId).toBe('mic-bt');
    stop();
    expect(getCallMicDeviceId()).toBeNull();
    expect(useCallAudio.getState().inputs).toEqual([]);
  });

  it('keeps the old microphone choice when the switch fails', async () => {
    const f = fakeMedia([...builtIn, ...headset]);
    stop = watchCallDevices(f.media);
    mic.restart = async () => {
      throw new Error('NotReadableError');
    };
    await expect(chooseCallInput('mic-bt')).rejects.toThrow(/NotReadableError/);
    expect(getCallMicDeviceId()).toBeNull();
  });
});
