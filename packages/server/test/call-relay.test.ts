import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CallRecord, WireEvent } from '@patch/wire';
import { CallRelay } from '../src/ws/call-relay.js';

const live: CallRecord = {
  callId: 'call-1',
  kind: 'direct',
  chatId: 'chat-1',
  state: 'live',
  surfaceId: 'phone',
  surfaceKind: 'mobile',
  sessionId: null,
  startedAt: 1,
  rev: 4,
};

function relay(path: string) {
  const sent: WireEvent[] = [];
  const error = vi.fn();
  const r = new CallRelay({
    logger: { error, warn: vi.fn(), info: vi.fn() } as never,
    sendToAll: (e) => sent.push(e),
    sendToKinds: () => 0,
    onMissed: () => undefined,
    sendToHost: () => true,
    hostOfChat: async () => 'host-1',
    path,
  });
  return { r, sent, error };
}

const callSet = (r: CallRelay) => r.snapshot().find((e) => e.type === 'call.set');

describe('call records across a server restart', () => {
  it('a call held before the restart is lost to a surface that connects, not gone', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');
    relay(path).r.fromHost('host-1', { type: 'call.set', records: [live] });

    const after = relay(path).r;
    expect(callSet(after)).toMatchObject({
      records: [{ callId: 'call-1', state: 'lost', rev: 5 }],
    });

    // The host states its records again: they replace what was kept.
    after.fromHost('host-1', { type: 'call.set', records: [live] });
    expect(callSet(after)).toMatchObject({ records: [{ state: 'live', rev: 4 }] });
  });

  it('a call that ended before the restart stays ended', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');
    const before = relay(path).r;
    before.fromHost('host-1', { type: 'call.set', records: [live] });
    before.fromHost('host-1', {
      type: 'call.record',
      record: { ...live, state: 'ended', endReason: 'hung_up', rev: 5 },
    });
    expect(callSet(relay(path).r)).toMatchObject({ records: [] });
  });

  it('a paused call stays paused: it has no line to lose, so nothing redials it', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');
    const paused: CallRecord = { ...live, state: 'paused', pauseReason: 'quiet' };
    relay(path).r.fromHost('host-1', { type: 'call.set', records: [paused] });

    const after = relay(path).r;
    expect(callSet(after)).toMatchObject({ records: [{ state: 'paused', rev: 4 }] });
    after.hostDown('host-1');
    expect(callSet(after)).toMatchObject({ records: [{ state: 'paused', rev: 4 }] });
  });

  it('an unreadable file is said and starts with no calls', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');
    writeFileSync(path, '{"host-1": [{"callId": ');
    const { r, error } = relay(path);
    expect(callSet(r)).toMatchObject({ records: [] });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ path }),
      'calls: the kept records are unreadable; starting with none',
    );
  });
});
