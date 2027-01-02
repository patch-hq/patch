import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CallRecord, WireEvent } from '@patch/wire';
import { CallRelay } from '../src/ws/call-relay.js';
import { ringEndedPush } from '../src/notifications/ring-ended-push.js';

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

function relay(path: string, onRingEnded?: (r: CallRecord) => void) {
  const sent: WireEvent[] = [];
  const toHost: Array<{ hostId: string; event: WireEvent }> = [];
  const error = vi.fn();
  const r = new CallRelay({
    isConnected: () => true,
    ...(onRingEnded ? { onRingEnded } : {}),
    logger: { error, warn: vi.fn(), info: vi.fn() } as never,
    sendToAll: (e) => sent.push(e),
    onMissed: () => undefined,
    sendToHost: (hostId, _surfaceId, event) => toHost.push({ hostId, event }) > 0,
    hostOfChat: async () => 'host-1',
    path,
  });
  return { r, sent, toHost, error };
}

const callSet = (r: CallRelay) => r.snapshot();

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

  it('a host that missed its release is told the call moved, not that it never came', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');
    const before = relay(path).r;
    before.fromHost('host-1', { type: 'call.set', records: [live] });
    before.moved({ ...live, chatId: 'chat-2', rev: 5 }, 'host-2', 'Garden');

    const { r, toHost } = relay(path);
    r.fromHost('host-1', { type: 'call.set', records: [live] });
    expect(toHost).toEqual([
      {
        hostId: 'host-1',
        event: { type: 'call.release', callId: 'call-1', toName: 'another chat' },
      },
    ]);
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

describe('a ring that ends stops ringing on every phone (spec/09 § `patch_call`)', () => {
  const ringing: CallRecord = {
    ...live,
    callId: 'ring-1',
    kind: 'agent',
    state: 'ringing',
    surfaceId: null,
    surfaceKind: null,
    rev: 1,
  };
  const path = () => join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json');

  it('is reported once the ring is no longer ringing, however it ended, and not before', () => {
    const ended = vi.fn();
    const { r } = relay(path(), ended);
    r.fromHost('host-1', { type: 'call.record', record: ringing });
    expect(ended).not.toHaveBeenCalled();
    r.fromHost('host-1', {
      type: 'call.record',
      record: { ...ringing, state: 'ended', endReason: 'declined', rev: 2 },
    });
    expect(ended).toHaveBeenCalledWith(
      expect.objectContaining({ callId: 'ring-1', endReason: 'declined' }),
    );
    r.fromHost('host-1', { type: 'call.record', record: { ...live, rev: 5 } });
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('sends each phone one silent push naming the call, and says when it cannot', async () => {
    const sendData = vi.fn(async () => ({ failed: [] as string[] }));
    const logger = { info: vi.fn(), warn: vi.fn() };
    const push = ringEndedPush({
      phones: () => [{ token: 'a' }, { token: 'a' }, { token: 'b' }],
      sendData,
      logger,
    });
    await push({ ...ringing, state: 'ended' });
    expect(sendData).toHaveBeenCalledWith(['a', 'b'], { kind: 'call_ended', callId: 'ring-1' });
    sendData.mockRejectedValueOnce(new Error('fcm down'));
    await push({ ...ringing, state: 'ended' });
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('a command for a call no host has', () => {
  const phone = { surfaceId: 'phone', surfaceKind: 'mobile' };
  const cmd = (op: 'accept' | 'end') =>
    ({ type: 'call.command', requestId: 'q', op, callId: 'forged' }) as const;

  it('refuses to answer it, so the phone stops waiting, and takes ending it as done', async () => {
    const { r, toHost } = relay(join(mkdtempSync(join(tmpdir(), 'patch-calls-')), 'calls.json'));
    expect(await r.command(phone, cmd('accept'))).toEqual({ refused: expect.any(String) });
    expect(await r.command(phone, cmd('end'))).toEqual({ type: 'call.ack', requestId: 'q' });
    expect(toHost).toEqual([]);
  });
});
