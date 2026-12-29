import { describe, expect, it } from 'vitest';
import type { CallRecord } from '@patch/wire';
import { SurfaceCalls } from '../src/voice/surface-calls.js';

const record: CallRecord = {
  callId: 'call-1',
  kind: 'direct',
  chatId: 'a',
  state: 'live',
  surfaceId: 'phone',
  surfaceKind: 'mobile',
  sessionId: null,
  startedAt: 1,
  rev: 1,
};

describe('an audio session', () => {
  it('holds its chat from when it opens to when its socket closes, and tells who follows', () => {
    const calls = new SurfaceCalls({ now: () => 1_000 });
    const told: string[] = [];
    calls.onChange((surfaceId) => told.push(surfaceId));
    const close = calls.openSession('phone', 'a');
    const again = calls.openSession('phone', 'a');
    close();
    close();
    expect([...calls.chatsHeldBy('phone')]).toEqual(['a']);
    again();
    expect([...calls.chatsHeldBy('phone')]).toEqual([]);
    expect(told).toEqual(Array(4).fill('phone'));
  });

  it('tells a surface whose call record has gone', () => {
    let records: CallRecord[] = [record];
    const calls = new SurfaceCalls({ now: () => 1_000 });
    calls.readRecordsFrom(() => records);
    calls.recordsChanged();
    const told: string[] = [];
    calls.onChange((surfaceId) => told.push(surfaceId));
    records = [];
    calls.recordsChanged();
    expect(told).toEqual(['phone']);
  });
});

describe('a direct call held by a surface that may only make calls', () => {
  it('follows the call to its new chat, so its end is still taken once the record has gone', () => {
    let records: CallRecord[] = [record];
    const calls = new SurfaceCalls({ now: () => 1_000 });
    calls.readRecordsFrom(() => records);
    calls.startDirect('phone', 'a', 'call-1');
    records = [{ ...record, chatId: 'b', rev: 2 }];
    calls.recordsChanged();
    // The host has announced the end before the device reports it.
    records = [];
    calls.recordsChanged();
    expect(calls.holdsDirect('phone', 'b', 'call-1')).toBe(true);
    // Nobody else holds it.
    expect(calls.holdsDirect('desk', 'b', 'call-1')).toBe(false);
    calls.endDirect('phone', 'b', 'call-1');
    expect(calls.holdsDirect('phone', 'b', 'call-1')).toBe(false);
  });

  /** A call started on `a` and moved to `b`, with its record gone since. */
  function moved() {
    let now = 1_000;
    let records: CallRecord[] = [record];
    const calls = new SurfaceCalls({ now: () => now });
    calls.readRecordsFrom(() => records);
    calls.startDirect('phone', 'a', 'call-1');
    records = [{ ...record, chatId: 'b', rev: 2 }];
    calls.recordsChanged();
    records = [];
    return { calls, wait: (ms: number) => (now += ms) };
  }

  it('still counts on the chat it left for ten seconds, and follows only the one it is on', () => {
    const { calls, wait } = moved();
    expect([...calls.chatsHeldBy('phone')]).toEqual(['b']);
    wait(9_999);
    // A turn names no call.
    expect(calls.holdsDirect('phone', 'a')).toBe(true);
    expect(calls.holdsDirect('phone', 'a', 'call-2')).toBe(false);
    expect(calls.holdsDirect('desk', 'a')).toBe(false);
    // Using it does not make it last longer.
    wait(1);
    expect(calls.holdsDirect('phone', 'a')).toBe(false);
    expect(calls.holdsDirect('phone', 'b')).toBe(true);
  });

  it('takes an end naming a chat it left, whenever it comes, and lets the call go', () => {
    const { calls, wait } = moved();
    wait(60_000);
    expect(calls.endDirect('desk', 'a', 'call-1')).toBe(false);
    expect(calls.endDirect('phone', 'a', 'call-2')).toBe(false);
    expect(calls.endDirect('phone', 'never', 'call-1')).toBe(false);
    expect(calls.endDirect('phone', 'a', 'call-1')).toBe(true);
    expect([...calls.chatsHeldBy('phone')]).toEqual([]);
    expect(calls.endDirect('phone', 'a', 'call-1')).toBe(false);
  });

  it.each(['a', 'b'])('an end naming %s also lets go of a start that came after the move', (on) => {
    const { calls } = moved();
    calls.startDirect('phone', 'a', 'call-1');
    calls.startDirect('phone', 'c', 'call-2');
    calls.startDirect('desk', 'a', 'call-1');
    expect(calls.endDirect('phone', on, 'call-1')).toBe(true);
    expect([...calls.chatsHeldBy('phone')]).toEqual(['c']);
    expect([...calls.chatsHeldBy('desk')]).toEqual(['a']);
  });
});
