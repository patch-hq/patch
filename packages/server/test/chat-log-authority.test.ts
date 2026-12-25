// The server is the log of record for a chat's transcript (spec/01 § Message
// log): a finished event is committed before it is broadcast, a resend is not
// broadcast twice, a contradiction is refused, and the host is told how far the
// server's log reaches.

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

const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('the server as the log of record', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-authority-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(51));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const link = new InProcessHostLink();
    const built = await buildAll({
      logger: false,
      registry,
      hostLink: link,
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
    await link.emit({ type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '/w' });
    // Watching the chat is what makes a surface receive its transcript events live.
    client.history('c1');
    await wait(30);
    const say = (seq: number, content = `m${seq}`): WireEvent =>
      ({ type: 'chat.message', chatId: 'c1', role: 'assistant', content, seq }) as WireEvent;
    const state = (lastSeq: number): WireEvent =>
      ({
        type: 'chat.state',
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'auto',
        folder: '/w',
        lastUpdated: 1,
        lastSeq,
      }) as WireEvent;
    return { built, link, client, say, state, jwt };
  }

  it('commits an event before the surface sees it', async () => {
    const t = await start();
    try {
      const heldWhenSeen: Promise<boolean>[] = [];
      t.client.on('chat.message', (e) =>
        heldWhenSeen.push(
          t.built.store.records
            .page('c1', { limit: 10 })
            .then((page) => page.entries.some((h) => (h as { seq: number }).seq === e.seq)),
        ),
      );
      await t.link.emit(t.say(1));
      await t.link.emit(t.say(2));
      await wait();
      expect(await Promise.all(heldWhenSeen)).toEqual([true, true]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('does not broadcast a resend of an event it already holds, and still broadcasts an update', async () => {
    const t = await start();
    try {
      const seen: string[] = [];
      t.client.on('chat.message', (e) => seen.push(`${e.seq}:${e.content}`));
      await t.link.emit(t.say(1));
      await t.link.emit(t.say(1)); // the host resends after a dropped link
      await t.link.emit(t.say(1, 'filled in later'));
      await wait();
      expect(seen).toEqual(['1:m1', '1:filled in later']);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('refuses an event that contradicts the log, and says so', async () => {
    const t = await start();
    try {
      const seen: number[] = [];
      t.client.on('chat.tool_call', (e) => seen.push(e.seq));
      await t.link.emit(t.say(1));
      await t.link.emit({
        type: 'chat.tool_call',
        chatId: 'c1',
        seq: 1,
        tool: 'Bash',
        args: {},
        callId: 'k',
      } as WireEvent);
      await wait();
      expect(seen).toEqual([]);
      expect((await t.built.store.records.page('c1', { limit: 10 })).entries).toHaveLength(1);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('tells a host starting a job chat again where its record left off', async () => {
    const t = await start();
    try {
      const job = await t.built.app.inject({
        method: 'POST',
        url: '/api/jobs',
        headers: { authorization: `Bearer ${t.jwt}` },
        payload: {
          name: 'durable',
          trigger: { type: 'cron', expression: '0 9 * * *' },
          action: { type: 'continue', hostId: 'd1', folder: '/w', prompt: 'go' },
        },
      });
      const { id } = job.json() as { id: string };
      const chatId = `jobchat-${id}`;
      await t.built.store.records.append([{ ...t.say(460), chatId } as WireEvent]);
      await t.built.app.inject({
        method: 'POST',
        url: `/api/jobs/${id}/run`,
        headers: { authorization: `Bearer ${t.jwt}` },
        payload: {},
      });
      const spawns = t.link.sent.filter((s) => s.event.type === 'chat.spawn_request');
      expect(spawns.map((s) => s.event)).toMatchObject([{ chatId, nextSeq: 461 }]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('routes an addressed event to the surface that asked, and keeps it', async () => {
    const t = await start();
    try {
      const got: number[] = [];
      t.client.on('chat.message', (e) => got.push(e.seq));
      await t.link.emit({ ...t.say(7), forSurfaceId: 'srf-1' } as WireEvent);
      await wait();
      expect(got).toEqual([7]);
      expect(
        (await t.built.store.records.page('c1', { limit: 10 })).entries.map(
          (h) => (h as { seq: number }).seq,
        ),
      ).toEqual([7]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('sends the host nothing about how far its log reaches: the outbox acknowledges, per host', async () => {
    const t = await start();
    try {
      for (let seq = 1; seq <= 5; seq++) t.link.emit(t.say(seq));
      await t.link.emit(t.say(1)); // a resend
      await wait(250);
      expect(t.link.sent.map((s) => s.event.type).filter((x) => x.startsWith('chat.'))).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('never asks a host for history or sends it any, whatever its log reaches', async () => {
    const t = await start();
    try {
      for (let seq = 1; seq <= 4; seq++) t.link.emit(t.say(seq));
      await wait();
      t.link.sent.length = 0;
      // Ahead of the server, then behind it: the outbox is the only delivery.
      await t.link.emit(t.state(9));
      await t.link.emit(t.state(1));
      await wait(2_500);
      expect(t.link.sent.map((s) => s.event.type)).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });

  it('streams live text without ever writing it to the log', async () => {
    const t = await start();
    try {
      const deltas: string[] = [];
      t.client.on('chat.message_delta', (e) => deltas.push(e.delta));
      await t.link.emit({
        type: 'chat.message_delta',
        chatId: 'c1',
        messageSeq: 1,
        delta: 'hel',
      } as WireEvent);
      await t.link.emit({
        type: 'chat.message_delta',
        chatId: 'c1',
        messageSeq: 1,
        delta: 'lo',
      } as WireEvent);
      await wait();
      expect(deltas).toEqual(['hel', 'lo']);
      expect((await t.built.store.records.page('c1', { limit: 10 })).entries).toEqual([]);
    } finally {
      await t.client.close();
      await t.built.app.close();
    }
  });
});
