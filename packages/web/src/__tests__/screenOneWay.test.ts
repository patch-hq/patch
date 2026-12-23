// A one-way call: each thing said goes to the chat after a pause, and nothing said meanwhile is lost.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OneWayCall, PAUSE_MS, QUIET_END_MS } from '../screen/oneWay.js';
import type { DictationHooks } from '../screen/dictation.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';

describe('OneWayCall', () => {
  let events: string[];
  let hooks: DictationHooks[];
  let finishes: Array<(text: string) => void>;
  let ended: Array<Error | null>;
  const make = (): OneWayCall =>
    new OneWayCall({
      record: async () => {
        events.push('record');
        return { cancel: () => events.push('rec cancel') } as unknown as VoiceRecording;
      },
      dictate: async (h) => {
        events.push('dictate');
        hooks.push(h);
        return {
          finish: () => new Promise((r) => finishes.push(r)),
          cancel: () => events.push('cancel'),
        };
      },
      send: (t) => events.push(`send ${t}`),
      changed: () => undefined,
      ended: (e) => ended.push(e),
    });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    hooks = [];
    finishes = [];
    ended = [];
  });
  afterEach(() => vi.useRealTimers());

  it('sends after a pause, recording the next words before the last are written out', async () => {
    const c = make();
    await flush();
    hooks[0]!.onPartial('turkey');
    await vi.advanceTimersByTimeAsync(PAUSE_MS - 100);
    hooks[0]!.onPartial('turkey is in');
    await vi.advanceTimersByTimeAsync(PAUSE_MS - 100);
    expect(finishes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(finishes).toHaveLength(1);
    // Recording again already; the engine is asked only once the last one is done.
    expect(events).toEqual(['record', 'dictate', 'record']);
    finishes[0]!('Turkey is in.');
    await flush();
    expect(events).toEqual(['record', 'dictate', 'record', 'send Turkey is in.', 'dictate']);
    c.end();
  });

  it('mute stops listening and drops what was not sent; unmute listens again', async () => {
    const c = make();
    await flush();
    hooks[0]!.onPartial('never mind');
    c.setMuted(true);
    await vi.advanceTimersByTimeAsync(PAUSE_MS * 2);
    expect(events).toEqual(['record', 'dictate', 'cancel', 'rec cancel']);
    c.setMuted(false);
    await flush();
    expect(events.slice(-2)).toEqual(['record', 'dictate']);
    c.end();
  });

  it('ends itself after a long quiet, and says why when the engine fails', async () => {
    make();
    await flush();
    await vi.advanceTimersByTimeAsync(QUIET_END_MS);
    expect(ended).toEqual([null]);
    make();
    await flush();
    hooks[1]!.onError('no key');
    expect(ended[1]!.message).toBe('no key');
  });
});
