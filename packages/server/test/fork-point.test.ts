// An edit or a side thread forks the provider's session where the SERVER's
// record says (spec/04 § Forking): the server finds the point from its own log
// and sends it to the host with the request. The host never reads its own log.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import type { WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const ref = (id: string) => ({ harness: 'claude-code', sessionId: 'sess-1', id });

describe('fork points come from the server record', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-forkpoint-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(52));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const link = new InProcessHostLink();
    const built = await buildAll({ logger: false, registry, hostLink: link });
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
    await link.emit({
      type: 'chat.spawned',
      chatId: 'c1',
      hostId: 'd1',
      folder: '/w',
    } as WireEvent);
    // The record: a user turn, the provider's reply (with its own id), a second user turn.
    await link.emit({
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'one',
      seq: 0,
    } as WireEvent);
    await link.emit({
      type: 'chat.message',
      chatId: 'c1',
      role: 'assistant',
      content: 'reply',
      seq: 1,
      nativeRef: ref('msg-1'),
    } as WireEvent);
    await link.emit({
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'two',
      seq: 2,
    } as WireEvent);
    await wait();
    link.sent.length = 0;
    return { built, link, client };
  }

  it('sends an edit to the host with the provider id of the entry the new branch keeps', async () => {
    const t = await start();
    try {
      t.client.send({
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 2,
        message: 'two, rephrased',
        localId: 'L1',
      });
      await wait();
      const sent = t.link.sent.map((s) => s.event);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        type: 'chat.fork_request',
        forkPoint: { throughNativeId: 'msg-1', fromSessionId: 'sess-1' },
      });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('replaces a fork point a surface supplies itself', async () => {
    const t = await start();
    try {
      t.client.send({
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 2,
        message: 'x',
        localId: 'L1',
        forkPoint: { throughNativeId: 'forged', fromSessionId: 'forged' },
      });
      await wait();
      expect(t.link.sent[0]!.event).toMatchObject({
        forkPoint: { throughNativeId: 'msg-1', fromSessionId: 'sess-1' },
      });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('starts an edit of the first turn from an empty context', async () => {
    const t = await start();
    try {
      t.client.send({
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 0,
        message: 'one, rephrased',
        localId: 'L1',
      });
      await wait();
      expect(t.link.sent[0]!.event).toMatchObject({
        type: 'chat.fork_request',
        forkPoint: { throughNativeId: null },
      });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('hangs a side thread off an entry that carries a provider id', async () => {
    const t = await start();
    try {
      t.client.send({
        type: 'chat.side_request',
        chatId: 'c1',
        seq: 1,
        message: '?',
        localId: 'L1',
      });
      await wait();
      expect(t.link.sent[0]!.event).toMatchObject({
        type: 'chat.side_request',
        forkPoint: { throughNativeId: 'msg-1', fromSessionId: 'sess-1' },
      });
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('refuses, to the surface and in words, a point the record cannot give, and sends the host nothing', async () => {
    const t = await start();
    try {
      const errors: Array<{ code: string }> = [];
      t.client.on('chat.error', (e) => errors.push(e.error));
      // Side thread off a user turn the provider never gave an id (not whole-turn forking here).
      t.client.send({
        type: 'chat.side_request',
        chatId: 'c1',
        seq: 2,
        message: '?',
        localId: 'L1',
      });
      // An edit of a seq that is not in the record at all.
      t.client.send({
        type: 'chat.fork_request',
        chatId: 'c1',
        seq: 9,
        message: 'x',
        localId: 'L2',
      });
      await wait();
      expect(errors.map((e) => e.code)).toEqual(['fork_point_not_found', 'fork_point_not_found']);
      expect(t.link.sent).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });
});
