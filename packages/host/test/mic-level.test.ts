// spec/07 — a microphone that sends nothing but digital silence is a failure
// the user must be told about, not a quiet room.

import { describe, it, expect } from 'vitest';
import { MicLevelWatch, micSilentMessage } from '../src/audio/micLevel.js';

const second = (fill = 0): Int16Array => new Int16Array(16000).fill(fill);

describe('MicLevelWatch', () => {
  it('flags 5s of pure digital silence, once', () => {
    const w = new MicLevelWatch();
    const fired: boolean[] = [];
    for (let i = 0; i < 7; i++) fired.push(w.feed(second(0)));
    expect(fired).toEqual([false, false, false, false, true, false, false]);
  });

  it('flags the near-zero dither a muted Android mic returns, which is not exact zeros', () => {
    const w = new MicLevelWatch();
    const dither = second(0);
    dither[100] = 8; // the -72 dBFS peak two phone dictation sessions recorded
    dither[200] = -8;
    const fired: boolean[] = [];
    for (let i = 0; i < 7; i++) fired.push(w.feed(dither));
    expect(fired).toEqual([false, false, false, false, true, false, false]);
  });

  it('never flags a microphone that carried any sound, however quiet', () => {
    const w = new MicLevelWatch();
    const quiet = second(0);
    quiet[100] = 40; // about -58 dBFS: a very quiet room, but a working mic
    const fired = [w.feed(quiet), ...Array.from({ length: 6 }, () => w.feed(second(0)))];
    expect(fired.every((f) => !f)).toBe(true);
  });

  it('reports the loudest sample in dBFS, and -Infinity for silence', () => {
    const w = new MicLevelWatch();
    expect(w.peakDbfs()).toBe(-Infinity);
    const s = second(0);
    s[5] = 16384;
    w.feed(s);
    expect(w.peakDbfs()).toBeCloseTo(-6.02, 1);
  });
});

describe('the silent-mic message', () => {
  it('names the fix for the device in hand', () => {
    expect(micSilentMessage('desktop')).toContain('Privacy & Security → Microphone');
    expect(micSilentMessage('mobile')).toContain('Android Settings → Apps → Patch → Permissions');
    expect(micSilentMessage('mobile')).toContain('Bluetooth');
    expect(micSilentMessage('mobile')).not.toContain('Mac');
  });
});
