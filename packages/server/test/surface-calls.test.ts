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
    // It holds nothing on the chat it left, and nobody else holds it.
    expect(calls.holdsDirect('phone', 'a', 'call-1')).toBe(false);
    expect(calls.holdsDirect('desk', 'b', 'call-1')).toBe(false);
    calls.endDirect('phone', 'b', 'call-1');
    expect(calls.holdsDirect('phone', 'b', 'call-1')).toBe(false);
  });
});
