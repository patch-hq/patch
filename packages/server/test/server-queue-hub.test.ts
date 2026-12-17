// The server-run queue through the real hub: a surface sends while a turn is
// running, the server holds the message, and releases it when the chat idles.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { SESSION_HOST_PROTOCOL } from '@patch/wire';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { createHostFacts } from './support/turn-facts.js';

const wait = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('server-run queue through the hub', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-sqhub-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(31));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hostLink = new InProcessHostLink();
    const built = await buildAll({
      logger: false,
      registry,
      hostLink,
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(built.app.server.address() as AddressInfo).port}/ws`;
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'b',
    });
    const client = new WireTestClient({ url, auth: jwt });
    await client.connect();
    await client.waitFor('host.online');

    // The host announces itself, and a chat.
    await hostLink.emit({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      hostId: 'd1',
      hostName: 'host',
      platform: 'linux',
      arch: 'x64',
      hostVersion: '1.0.0',
      updateAvailable: false,
      permissionModeDefault: 'auto',
      runsManager: true,
      backends: [],
      components: [],
    } as never);
    await hostLink.emit({ type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '/w' });
    // The host reports facts (a turn started, a turn ended); the server decides.
    const facts = createHostFacts();
    const state = async (activity: string): Promise<void> => {
      for (const f of facts({
        type: 'chat.state',
        chatId: 'c1',
        hostId: 'd1',
        activity,
        permissionMode: 'auto',
        folder: '/w',
        lastUpdated: 1,
      } as never)) {
        await hostLink.emit(f);
      }
    };
    return { built, hostLink, client, state };
  }

  it('holds a message sent behind a running turn and releases it when the chat idles', async () => {
    const t = await start();
    try {
      t.state('running');
      const got: string[] = [];
      t.client.on('chat.input_ack', (e) => got.push(`ack:${e.localId}`));
      t.client.on('chat.queued', (e) => got.push(`queued:${e.localId}`));
      t.client.on('chat.dequeued', (e) => got.push(`dequeued:${e.localId}:${e.reason}`));
      const activities: string[] = [];
      t.client.on('chat.state', (e) => activities.push(String(e.activity)));

      t.client.sendInput({ chatId: 'c1', message: 'while you work', localId: 'L1' });
      await wait();
      expect(got).toEqual(['ack:L1', 'queued:L1']);
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toEqual([]);

      t.state('idle'); // the turn ends
      await wait();
      expect(got).toEqual(['ack:L1', 'queued:L1', 'dequeued:L1:running']);
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('hands a message to a host that takes them straight in even while its turn runs, and passes a cancel on to it', async () => {
    const t = await start();
    try {
      t.hostLink.protocol = SESSION_HOST_PROTOCOL;
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'while you work', localId: 'L1' });
      await wait();
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toHaveLength(1);

      t.client.send({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' });
      await wait();
      const passed = t.hostLink.sent.filter((s) => s.event.type === 'chat.unqueue_request');
      expect(passed).toHaveLength(1);
      expect(passed[0]!.event).toMatchObject({ localId: 'L1', forSurfaceId: 'srf-1' });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('tells only the surface that asked when a queue control is refused', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'one', localId: 'L1' });
      await wait();
      const refused: unknown[] = [];
      t.client.on('chat.queue_refused', (e) => refused.push(e));
      t.client.send({ type: 'chat.promote_request', chatId: 'c1', localId: 'nope' });
      t.client.send({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'nope' });
      t.client.send({
        type: 'chat.edit_queued_request',
        chatId: 'c1',
        localId: 'nope',
        message: 'x',
      });
      await wait();
      expect(refused).toMatchObject([
        { action: 'promote', localId: 'nope', reason: 'unknown' },
        { action: 'unqueue', localId: 'nope', reason: 'unknown' },
        { action: 'edit', localId: 'nope', reason: 'unknown' },
      ]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('hands the waiting messages to the host when it asks at a tool boundary', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'one', localId: 'L1' });
      t.client.sendInput({ chatId: 'c1', message: 'two', localId: 'L2' });
      await wait();

      await t.hostLink.emit({ type: 'patch.queue_pull.request', requestId: 'r1', chatId: 'c1' });
      await wait();
      const reply = t.hostLink.sent.find((s) => s.event.type === 'patch.queue_pull.response')!;
      expect(reply.hostId).toBe('d1');
      expect(
        (reply.event as { items: Array<{ localId: string }>; requestId: string }).items.map(
          (i) => i.localId,
        ),
      ).toEqual(['L1', 'L2']);

      // Taken once: the chat idling afterwards has nothing left to release.
      t.state('idle');
      await wait();
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.input')).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('cancels a message it holds without involving the host', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'one', localId: 'L1' });
      await wait();
      const dequeued: string[] = [];
      t.client.on('chat.dequeued', (e) => dequeued.push(`${e.localId}:${e.reason}`));
      t.client.send({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'L1' });
      await wait();
      expect(dequeued).toEqual(['L1:cancelled']);
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.unqueue_request')).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('edits a message it holds in place, and tells the surface', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'one', localId: 'L1' });
      await wait();
      const queued: string[] = [];
      t.client.on('chat.queued', (e) => queued.push(`${e.localId}:${e.message}:${e.queueSeq}`));
      t.client.send({
        type: 'chat.edit_queued_request',
        chatId: 'c1',
        localId: 'L1',
        message: 'one, changed',
      });
      await wait();
      expect(queued).toEqual(['L1:one, changed:1']);
      expect(t.hostLink.sent.filter((s) => s.event.type === 'chat.edit_queued_request')).toEqual(
        [],
      );
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('send now stops the running turn through the host and sends that message and the ones above it', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.sendInput({ chatId: 'c1', message: 'one', localId: 'L1' });
      t.client.sendInput({ chatId: 'c1', message: 'two', localId: 'L2' });
      await wait();
      t.client.send({ type: 'chat.promote_request', chatId: 'c1', localId: 'L2' });
      await wait();
      const promotes = t.hostLink.sent.filter((s) => s.event.type === 'chat.promote_request');
      expect(promotes).toHaveLength(1);

      // The turn ends; L2 was pressed, so L1 and L2 go, in order.
      t.state('idle');
      await wait();
      const released = t.hostLink.sent.filter((s) => s.event.type === 'chat.input');
      expect(released.map((s) => (s.event as { localId: string }).localId)).toEqual(['L1', 'L2']);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('does not pass a control for a message it no longer holds on to the host', async () => {
    const t = await start();
    try {
      t.state('running');
      t.client.send({ type: 'chat.unqueue_request', chatId: 'c1', localId: 'host-held' });
      t.client.send({
        type: 'chat.edit_queued_request',
        chatId: 'c1',
        localId: 'host-held',
        message: 'x',
      });
      t.client.send({ type: 'chat.promote_request', chatId: 'c1', localId: 'host-held' });
      await wait();
      const types = t.hostLink.sent.map((s) => s.event.type);
      expect(types).not.toContain('chat.unqueue_request');
      expect(types).not.toContain('chat.edit_queued_request');
      expect(types).not.toContain('chat.promote_request');
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });
});
