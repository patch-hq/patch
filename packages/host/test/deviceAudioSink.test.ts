// The device's reply audio is paced to its buffer, levelled, and ordered with its events (spec/16 § Audio WSS).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceAudioSink, DEVICE_LEAD_MS } from '../src/audio/deviceAudioSink.js';

const tone = (n: number, amp: number): Int16Array =>
  Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 7) * amp));

describe('DeviceAudioSink', () => {
  let clock = 0;
  beforeEach(() => {
    clock = 0;
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const advance = (ms: number): void => {
    for (let t = 0; t < ms; t += 20) {
      clock += 20;
      vi.advanceTimersByTime(20);
    }
  };
  const make = (): { sink: DeviceAudioSink; frames: Int16Array[]; log: string[] } => {
    const frames: Int16Array[] = [];
    const log: string[] = [];
    const sink = new DeviceAudioSink({
      sendBinary: (p) => {
        frames.push(p);
        log.push('pcm');
      },
    });
    return { sink, frames, log };
  };
  const ms = (frames: Int16Array[]): number => frames.reduce((n, f) => n + f.length, 0) / 48;

  it('a burst of ten seconds goes out no further ahead of playback than the lead', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000 * 10, 8000));
    expect(ms(frames)).toBeLessThanOrEqual(DEVICE_LEAD_MS + 40);
    expect(ms(frames)).toBeGreaterThan(DEVICE_LEAD_MS - 80);
    advance(5000);
    expect(ms(frames)).toBeLessThanOrEqual(5000 + DEVICE_LEAD_MS + 40);
    expect(ms(frames)).toBeGreaterThan(5000 + DEVICE_LEAD_MS - 120);
    advance(6000);
    // 24 kHz in, 48 kHz out, less the sliver the upsampler holds back for the next chunk.
    expect(ms(frames)).toBeGreaterThan(9990);
    expect(ms(frames)).toBeLessThanOrEqual(10000);
  });

  it('sends 40 ms frames of 48 kHz audio', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000, 8000));
    expect(frames[0]!.length).toBe(1920);
  });

  it('keeps events in order with the audio they describe', () => {
    const { sink, log } = make();
    sink.event(() => log.push('chunk'));
    sink.push24(tone(24000 * 4, 8000));
    sink.event(() => log.push('end'));
    advance(10000);
    expect(log[0]).toBe('chunk');
    expect(log[log.length - 1]).toBe('end');
    expect(log.indexOf('end')).toBe(log.lastIndexOf('pcm') + 1);
  });

  it('a barge-in drops what has not been sent', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000 * 10, 8000));
    const before = frames.length;
    sink.flush();
    advance(10000);
    expect(frames.length).toBe(before);
  });

  it('brings quiet speech up to near full scale and never past it', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000, 6000));
    advance(2000);
    const peak = Math.max(...frames.flatMap((f) => [...f].map(Math.abs)));
    expect(peak).toBeGreaterThan(0.8 * 32767);
    expect(peak).toBeLessThanOrEqual(32767);
  });

  it('leaves silence alone', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000, 40));
    advance(2000);
    const peak = Math.max(...frames.flatMap((f) => [...f].map(Math.abs)));
    expect(peak).toBeLessThan(200);
  });

  it('a pause between replies restarts the pacing clock', () => {
    const { sink, frames } = make();
    sink.push24(tone(24000, 8000));
    advance(10000);
    const before = frames.length;
    sink.push24(tone(24000 * 4, 8000));
    expect(ms(frames.slice(before))).toBeGreaterThan(DEVICE_LEAD_MS - 80);
  });

  it('drain sends everything waiting at once; stop sends nothing more', () => {
    const { sink, frames, log } = make();
    sink.push24(tone(24000 * 6, 8000));
    sink.event(() => log.push('end'));
    sink.drain();
    expect(ms(frames)).toBeGreaterThan(5900);
    expect(log[log.length - 1]).toBe('end');
    const n = frames.length;
    sink.stop();
    sink.push24(tone(24000, 8000));
    advance(5000);
    expect(frames.length).toBe(n);
  });
});
