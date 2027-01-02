// The server passes calls between hosts and surfaces (spec/07 § A call is a
// record): it remembers each host's last records for a surface that connects,
// sends a surface's commands to the host the call lives on, and tells a host when a surface that held a call
// has gone. The host owns the records; none of this is the server's to change.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { CallRecord } from '@patch/wire';
import { CALL_RESUME_WINDOW_MS } from '@patch/wire/audio';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { observe } from './helpers/observe.js';

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'call-1',
  kind: 'agent',
  chatId: 'c1',
  state: 'live',
  surfaceId: 'phone-1',
  surfaceKind: 'mobile',
  sessionId: 'sess-1',
  startedAt: 5,
  rev: 1,
  ...over,
});

describe('WS hub — live voice calls', () => {
  let dir: string;
  let hostLink: InProcessHostLink;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let url: string;
  let registry: Registry;
  const user = generateUserKeypair(() => new Uint8Array(32).fill(91));
  let n = 0;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-wshub-calls-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    hostLink = new InProcessHostLink();
    built = await buildAll({ logger: false, registry, hostLink, hostAway: { graceMs: 0 } });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    url = `ws://127.0.0.1:${(built.app.server.address() as AddressInfo).port}/ws`;
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Connect a surface and return it with the `call.set` from its greeting. */
  async function connect(): Promise<{
    client: WireTestClient;
    greeting: { records: CallRecord[] };
    surfaceId: string;
  }> {
    const surfaceId = `srf-${++n}`;
    registry.upsertSurface({ surfaceId, surfaceKind: 'web', label: 'browser', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind: 'web',
      label: 'browser',
    });
    const client = new WireTestClient({ url, auth: jwt });
    const greeting = client.waitFor('call.set');
    await client.connect();
    return { client, greeting: await greeting, surfaceId };
  }

  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
  const sentToHost = (type: string) => hostLink.sent.filter((f) => f.event.type === type);

  it('a call lost past the resume window no longer holds the server (self-update) back', async () => {
    await hostLink.emit({
      type: 'call.record',
      record: record({ state: 'lost', lostAt: Date.now() }),
    });
    await settle();
    expect(built.calls.active()).toBe(1);
    await hostLink.emit({
      type: 'call.record',
      record: record({ rev: 2, state: 'lost', lostAt: Date.now() - CALL_RESUME_WINDOW_MS - 1000 }),
    });
    await settle();
    expect(built.calls.active()).toBe(0);
  });

  it('greets a surface with no calls when none are live', async () => {
    const { client, greeting } = await connect();
    expect(greeting).toEqual({ type: 'call.set', records: [] });
    await client.close();
  });

  it('a surface that connects after a record is told it, and not after it ended', async () => {
    await hostLink.emit({ type: 'call.record', record: record() });
    await settle();
    const first = await connect();
    expect(first.greeting.records).toEqual([record()]);
    await first.client.close();

    await hostLink.emit({ type: 'call.record', record: record({ rev: 2, state: 'ended' }) });
    await settle();
    const second = await connect();
    expect(second.greeting.records).toEqual([]);
    await second.client.close();
  });

  it('passes each change to every surface, the newest rev winning, and a late older one ignored', async () => {
    const { client } = await connect();
    const seen = client.waitFor('call.record');
    await hostLink.emit({ type: 'call.record', record: record({ rev: 3, state: 'paused' }) });
    expect((await seen).record.state).toBe('paused');
    await hostLink.emit({ type: 'call.record', record: record({ rev: 2 }) });
    await settle();
    const late = await connect();
    expect(late.greeting.records).toMatchObject([{ state: 'paused', rev: 3 }]);
    await late.client.close();
    await client.close();
  });

  it("a host's set replaces what it held, and keeps other hosts' calls", async () => {
    hostLink.addOnlineHost('d2');
    const other = record({ callId: 'call-2', chatId: 'c2' });
    await hostLink.emit({ type: 'call.record', record: other }, 'd2');
    await hostLink.emit({ type: 'call.record', record: record() }, 'd1');
    await settle();
    const { client } = await connect();
    const next = client.waitFor('call.set');
    await hostLink.emit({ type: 'call.set', hostId: 'd1', records: [] }, 'd1');
    expect((await next).records).toEqual([other]);
    await client.close();
  });

  it('a host going offline does not end its calls, but they read lost at once; its return restates them', async () => {
    await hostLink.emit({ type: 'call.record', record: record() });
    await settle();
    const { client } = await connect();
    const lost = client.waitFor('call.set');
    hostLink.setStatus('offline');
    expect((await lost).records).toMatchObject([{ callId: 'call-1', state: 'lost', rev: 2 }]);

    const back = client.waitFor('call.set');
    await hostLink.emit({ type: 'call.set', hostId: 'd1', records: [record({ rev: 3 })] }, 'd1');
    expect((await back).records).toMatchObject([{ state: 'live', rev: 3 }]);
    await client.close();
  });

  describe('a call whose device is not connected (spec/07 § Dropped calls)', () => {
    const gone = (): unknown[] => sentToHost('call.surface_gone').map((f) => f.event);
    const held = (surfaceId: string, over: Partial<CallRecord> = {}): CallRecord =>
      record({ kind: 'direct', state: 'connecting', sessionId: null, surfaceId, ...over });

    it('its host is told when the device dropped before the call had a record', async () => {
      const { client, surfaceId } = await connect();
      await client.close();
      await settle();
      expect(gone()).toEqual([]);
      await hostLink.emit({ type: 'call.record', record: held(surfaceId) });
      await settle();
      expect(gone()).toEqual([{ type: 'call.surface_gone', surfaceId }]);
    });

    it('its host is told when it states a call whose device left while the host was away', async () => {
      await hostLink.emit({
        type: 'call.set',
        hostId: 'd1',
        records: [held('phone-1', { state: 'live' })],
      });
      await settle();
      expect(gone()).toEqual([{ type: 'call.surface_gone', surfaceId: 'phone-1' }]);
    });

    it('nothing is said of a device that is here, nor of a call already lost or paused', async () => {
      const { client, surfaceId } = await connect();
      await hostLink.emit({ type: 'call.record', record: held(surfaceId) });
      await hostLink.emit({
        type: 'call.record',
        record: held('away', { callId: 'call-2', state: 'lost', lostAt: Date.now() }),
      });
      await hostLink.emit({
        type: 'call.record',
        record: held('away', { callId: 'call-3', state: 'paused', pauseReason: 'button' }),
      });
      await settle();
      expect(gone()).toEqual([]);
      await client.close();
    });
  });

  describe('commands', () => {
    it("go to the call's host, stamped with the sender, and are answered once handed on", async () => {
      await hostLink.emit({ type: 'call.record', record: record() });
      await settle();
      const { client, surfaceId } = await connect();
      const ack = client.waitFor('call.ack');
      client.send({ type: 'call.command', requestId: 'r1', op: 'end', callId: 'call-1' });
      expect(await ack).toEqual({ type: 'call.ack', requestId: 'r1' });
      // Nothing of the connection goes with it: a real host link serialises it.
      expect(() => JSON.stringify(sentToHost('call.command')[0]!.event)).not.toThrow();
      expect(sentToHost('call.command')).toEqual([
        expect.objectContaining({
          hostId: 'd1',
          event: expect.objectContaining({
            op: 'end',
            callId: 'call-1',
            surfaceId,
            surfaceKind: 'web',
          }),
        }),
      ]);
      await client.close();
    });

    it('name the desktop app as the desktop app, though its window signs in as a web surface', async () => {
      await hostLink.emit({ type: 'call.record', record: record() });
      await settle();
      const surfaceId = `srf-${++n}`;
      registry.upsertSurface({ surfaceId, surfaceKind: 'web', label: 'Mac', issuedAt: 1 });
      const jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId,
        surfaceKind: 'web',
        label: 'Mac',
      });
      const client = new WireTestClient({ url, auth: jwt, clientNativeVersion: '1.2.3' });
      await client.connect();
      const ack = client.waitFor('call.ack');
      client.send({ type: 'call.command', requestId: 'r3', op: 'end', callId: 'call-1' });
      await ack;
      expect(sentToHost('call.command').at(-1)!.event).toMatchObject({
        surfaceId,
        surfaceKind: 'desktop',
      });
      await client.close();
    });

    it("cannot name another surface: the sender's own id replaces what it claims", async () => {
      await hostLink.emit({ type: 'call.record', record: record() });
      await settle();
      const { client, surfaceId } = await connect();
      const ack = client.waitFor('call.ack');
      client.send({
        type: 'call.command',
        requestId: 'r2',
        op: 'move',
        callId: 'call-1',
        surfaceId: 'phone-1',
      });
      await ack;
      expect(sentToHost('call.command')[0]!.event).toMatchObject({ surfaceId });
      await client.close();
    });

    it("for a start, go to the chat's host", async () => {
      await observe(built.chatState, {
        type: 'chat.spawned',
        chatId: 'c1',
        hostId: 'd1',
        folder: '/tmp/x',
      } as never);
      const { client } = await connect();
      const ack = client.waitFor('call.ack');
      client.send({
        type: 'call.command',
        requestId: 'r3',
        op: 'start',
        chatId: 'c1',
        kind: 'agent',
      });
      await ack;
      expect(sentToHost('call.command')).toHaveLength(1);
      await client.close();
    });

    it('for a call no host holds are only answered', async () => {
      const { client } = await connect();
      const ack = client.waitFor('call.ack');
      client.send({ type: 'call.command', requestId: 'r4', op: 'end', callId: 'gone' });
      expect(await ack).toMatchObject({ requestId: 'r4' });
      expect(sentToHost('call.command')).toEqual([]);
      await client.close();
    });
  });

  describe('an agent calling', () => {
    const RINGING = record({
      state: 'ringing',
      surfaceId: null,
      surfaceKind: null,
      sessionId: null,
      message: 'pick up',
    });

    it("is announced to every surface by the chat's host record", async () => {
      const { client } = await connect();
      const seen = client.waitFor('call.record');
      await hostLink.emit({ type: 'call.record', record: RINGING });
      expect((await seen).record).toMatchObject({ state: 'ringing', callId: 'call-1' });
      await client.close();
    });

    it('notifies once when a call is missed', async () => {
      const missed = vi.spyOn(built.callOrchestrator, 'missed').mockResolvedValue();
      await hostLink.emit({
        type: 'call.record',
        record: record({ callId: 'call-2', state: 'ringing', surfaceId: null, surfaceKind: null }),
      });
      await hostLink.emit({
        type: 'call.record',
        record: record({
          callId: 'call-2',
          rev: 2,
          state: 'ended',
          endReason: 'unanswered',
          surfaceId: null,
          surfaceKind: null,
        }),
      });
      await settle();
      expect(missed.mock.calls.map(([r]) => r.callId)).toEqual(['call-2']);
    });
  });

  describe('a surface that held a call going away', () => {
    it('is told to the host that holds the call, once its last connection closes', async () => {
      const { client, surfaceId } = await connect();
      await hostLink.emit({ type: 'call.record', record: record({ surfaceId }) });
      await settle();
      await client.close();
      await settle();
      expect(sentToHost('call.surface_gone')).toEqual([
        expect.objectContaining({ hostId: 'd1', event: { type: 'call.surface_gone', surfaceId } }),
      ]);
    });

    it('is not told for a surface that held no call', async () => {
      const holder = await connect();
      await hostLink.emit({
        type: 'call.record',
        record: record({ surfaceId: holder.surfaceId }),
      });
      const { client } = await connect();
      await client.close();
      await settle();
      expect(sentToHost('call.surface_gone')).toEqual([]);
      await holder.client.close();
    });
  });
});
