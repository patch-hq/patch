import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioEvent } from '@patch/wire/audio';
import { CallClips, CLIP_SAMPLE_RATE } from '../src/audio/callClips.js';

const state = (s: 'speaking' | 'listening'): AudioEvent =>
  ({ type: 'audio.state', sessionId: 's', state: s }) as AudioEvent;
const bargeIn = { type: 'audio.barge_in', sessionId: 's' } as AudioEvent;
const seconds = (n: number): Int16Array => new Int16Array(n * CLIP_SAMPLE_RATE);

describe('CallClips', () => {
  const sent: number[] = [];
  let clips: CallClips;
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    clips = new CallClips((pcm) => sent.push(pcm.length));
  });
  afterEach(() => vi.useRealTimers());

  it('sends the clip at once when nothing is speaking and resolves when it has played', async () => {
    const done = clips.play(seconds(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([CLIP_SAMPLE_RATE, CLIP_SAMPLE_RATE]);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(done).resolves.toBe(true);
  });

  it('holds the clip until the voice has stopped speaking', async () => {
    clips.observe(state('speaking'));
    const done = clips.play(seconds(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
    clips.observe(state('listening'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(done).resolves.toBe(true);
  });

  it('plays clips one after another', async () => {
    const first = clips.play(seconds(1));
    const second = clips.play(seconds(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await first;
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(second).resolves.toBe(true);
  });

  it('reports false when the user speaks over the clip', async () => {
    const done = clips.play(seconds(5));
    await vi.advanceTimersByTimeAsync(1000);
    clips.observe(bargeIn);
    await expect(done).resolves.toBe(false);
  });

  it('reports false, sending nothing, when the call ends while a clip waits', async () => {
    clips.observe(state('speaking'));
    const done = clips.play(seconds(1));
    clips.close();
    await expect(done).resolves.toBe(false);
    expect(sent).toEqual([]);
  });
});
