// voiceRecorder: the clip and the tee it builds from the shared mic capture.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMicCapture } from '../lib/micCapture.js';
import { startRecording } from '../lib/voiceRecorder.js';
import { createFakeMic, type FakeMic } from './helpers/fakeMic.js';

let mic: FakeMic;
beforeEach(() => {
  mic = createFakeMic();
  useMicCapture(mic);
});
afterEach(() => useMicCapture(null));

describe('voiceRecorder', () => {
  it('stop() returns a mono 16 kHz 16-bit PCM WAV of every captured sample', async () => {
    const rec = await startRecording();
    mic.emit([100, -100, 0]);
    mic.emit([32767, -32768]);
    const blob = await rec.stop();
    expect(blob.type).toBe('audio/wav');
    const buf = await blob.arrayBuffer();
    const view = new DataView(buf);
    const ascii = (o: number, n: number) => String.fromCharCode(...new Uint8Array(buf, o, n));
    expect(ascii(0, 4)).toBe('RIFF');
    expect(ascii(8, 4)).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(10); // 5 samples × 2 bytes
    expect(buf.byteLength).toBe(44 + 10);
  });

  it('reports each frame level once a listener is registered', async () => {
    const rec = await startRecording();
    mic.emit([1, 2], 0.2); // before onLevel: captured, nothing to call
    const levels: number[] = [];
    rec.onLevel((l) => levels.push(l));
    mic.emit([1, 2], 0.5);
    mic.emit([1, 2], 1);
    expect(levels).toEqual([0.5, 1]);
    rec.cancel();
  });

  it('frames after stop do not extend the clip', async () => {
    const rec = await startRecording();
    mic.emit([5, 5]);
    const blob = await rec.stop();
    expect(mic.subscribers).toHaveLength(0);
    expect((await blob.arrayBuffer()).byteLength).toBe(44 + 4);
  });

  it('tees the same frames to onPcm without changing the clip', async () => {
    const rec = await startRecording();
    const frames: Int16Array[] = [];
    rec.onPcm((pcm) => frames.push(pcm));
    mic.emit([1, 2, 3]);
    expect(frames).toHaveLength(1);
    expect([...frames[0]!]).toEqual([1, 2, 3]);
    const buf = await (await rec.stop()).arrayBuffer();
    expect(new DataView(buf).getUint32(40, true)).toBe(6);
  });

  it('replays audio captured before onPcm was registered, in order, then streams on', async () => {
    const rec = await startRecording();
    mic.emit([1, 2]);
    mic.emit([3]);
    const frames: number[][] = [];
    rec.onPcm((pcm) => frames.push([...pcm]));
    expect(frames).toEqual([[1, 2], [3]]);
    mic.emit([4]);
    expect(frames).toEqual([[1, 2], [3], [4]]);
    const buf = await (await rec.stop()).arrayBuffer();
    expect(new DataView(buf).getUint32(40, true)).toBe(8);
  });

  it('a recording that streams only keeps no clip', async () => {
    const rec = await startRecording({ keepClip: false });
    const frames: Int16Array[] = [];
    rec.onPcm((p) => frames.push(p));
    mic.emit([1, 2]);
    expect(frames).toHaveLength(1);
    await expect(rec.stop()).rejects.toThrow('keeps no clip');
  });

  it('cancel() unsubscribes and is idempotent', async () => {
    const rec = await startRecording();
    expect(mic.subscribers).toHaveLength(1);
    rec.cancel();
    rec.cancel();
    expect(mic.subscribers).toHaveLength(0);
  });

  it('logs a lost microphone loudly', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await startRecording();
    mic.fail(new Error('unplugged'));
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('surfaces a mic-permission rejection to the caller', async () => {
    mic.denyNext(new Error('mic denied'));
    await expect(startRecording()).rejects.toThrow('mic denied');
  });
});
