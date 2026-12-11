// The hands-free follow-up window (spec/07 § Session modes): opens when Patch
// stops speaking, tells the surface, closes on its own timer or when Patch speaks.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FollowUpWindow } from '../src/audio/follow-up.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function make(ms: number): { w: FollowUpWindow; sent: number[] } {
  const sent: number[] = [];
  const w = new FollowUpWindow({ ms, send: (s) => sent.push(s), now: () => Date.now() });
  return { w, sent };
}

describe('FollowUpWindow', () => {
  test('opens for the window’s seconds when Patch stops speaking, and closes when they pass', () => {
    const { w, sent } = make(30_000);
    w.setSpeaking(true);
    expect(sent).toEqual([]);
    w.setSpeaking(false);
    expect(sent).toEqual([30]);
    vi.advanceTimersByTime(29_999);
    expect(sent).toEqual([30]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([30, 0]);
  });

  test('Patch speaking again closes it', () => {
    const { w, sent } = make(10_000);
    w.setSpeaking(true);
    w.setSpeaking(false);
    w.setSpeaking(true);
    expect(sent).toEqual([10, 0]);
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([10, 0]);
  });

  test('off (0) never opens and says nothing', () => {
    const { w, sent } = make(0);
    w.setSpeaking(true);
    w.setSpeaking(false);
    expect(sent).toEqual([]);
    expect(w.sinceSpoke()).toBe(0);
  });

  test('says how long since Patch spoke: 0 while it speaks, undefined before it has', () => {
    const { w } = make(30_000);
    expect(w.sinceSpoke()).toBeUndefined();
    w.setSpeaking(true);
    expect(w.sinceSpoke()).toBe(0);
    w.setSpeaking(false);
    vi.advanceTimersByTime(4_000);
    expect(w.sinceSpoke()).toBe(4_000);
  });

  test('closing (the session ended) stops the timer and tells the surface once', () => {
    const { w, sent } = make(30_000);
    w.setSpeaking(true);
    w.setSpeaking(false);
    w.close();
    w.close();
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([30, 0]);
  });
});
