// After a server restart every host announces all its chats again, and what the host asks next waits its
// turn behind them. An announcement must not wait for the disk on another chat's behalf, or a host with
// many chats gets no answer until each has had a commit of its own.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintDaemonKey } from '@patch/auth';
import { decode, encode, WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';

const HOSTS = ['host-1', 'host-2'];

describe('a host announcing its chats again', () => {
  let dir: string;
  let built: BuiltApp;
  let user: ReturnType<typeof generateUserKeypair>;
  let letGo: () => void = () => undefined;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-reannounce-'));
    user = generateUserKeypair();
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    for (const hostId of HOSTS) {
      registry.setDaemonKey({ hostId, publicKey: user.publicKey, issuedAt: 1 });
    }
    built = await buildAll({ registry, logger: false });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    letGo();
    for (const ws of sockets.splice(0)) ws.close();
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** From here no write of `chatId`'s row reaches the disk until the test ends. */
  function holdWritesOf(chatId: string): { begun: () => boolean } {
    const { roster } = built.store;
    const upsert = roster.upsert.bind(roster);
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let begun = false;
    vi.spyOn(roster, 'upsert').mockImplementation(async (row) => {
      if (row.chatId === chatId) {
        begun = true;
        await held;
      }
      return upsert(row);
    });
    return { begun: () => begun };
  }

  async function host(hostId: string) {
    const { port } = built.app.server.address() as AddressInfo;
    const auth = await mintDaemonKey({ userPrivateKey: user.privateKey, hostId, label: hostId });
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    const heard: WireEvent[] = [];
    ws.on('message', (raw) => heard.push(decode(raw as Buffer)));
    await new Promise((resolve) => ws.once('open', resolve));
    const send = (event: object): void => ws.send(encode(event as WireEvent));
    send({
      type: 'hello',
      clientType: 'host',
      clientVersion: '1',
      auth,
      protocol: WIRE_PROTOCOL_VERSION,
      outboxEpoch: hostId,
    });
    await vi.waitFor(() => expect(heard.map((e) => e.type)).toContain('auth.ok'));
    const answers = (): string[] =>
      heard.flatMap((e) => (e.type === 'patch.api.response' ? [`${e.requestId} ${e.status}`] : []));
    return {
      send,
      announce(chatId: string): void {
        send({ type: 'chat.spawned', hostId, chatId, folder: '/p' });
        send({ type: 'chat.state', permissionMode: 'auto', chatId, lastUpdated: 1 });
      },
      /** Says `chatId` has a turn running, which changes its status. */
      facts(chatId: string): void {
        send({
          type: 'host.chat_facts',
          hostId,
          chats: [
            {
              chatId,
              turns: [{ turnId: 't', branchId: 'main' }],
              requests: [],
              pending: 0,
              owed: null,
              retrying: null,
              declaredQuestion: false,
              toolSince: null,
              failed: null,
              accountId: null,
            },
          ],
        });
      },
      async ask(requestId: string): Promise<void> {
        send({ type: 'patch.api.request', requestId, method: 'GET', path: '/api/healthz' });
        await vi.waitFor(() => expect(answers()).toContain(`${requestId} 200`));
      },
    };
  }

  it('is answered while the write of another of its chats is still on its way to the disk', async () => {
    const one = await host('host-1');
    const slow = holdWritesOf('slow');
    one.send({ type: 'chat.spawned', hostId: 'host-1', chatId: 'slow', folder: '/p' });
    one.announce('next');
    await one.ask('r1');
    expect(slow.begun()).toBe(true);
    expect(built.chatState.held('next')).toBeDefined();
  });

  it('is answered while what its own facts changed is still on its way to the disk', async () => {
    const one = await host('host-1');
    one.announce('slow');
    await one.ask('announced');
    await built.chatState.settled();
    const slow = holdWritesOf('slow');
    one.facts('slow');
    one.announce('next');
    await one.ask('r1');
    expect(slow.begun()).toBe(true);
  });

  it("is answered while another host's facts are still being applied", async () => {
    const [one, two] = [await host('host-1'), await host('host-2')];
    two.announce('slow');
    await two.ask('announced');
    await built.chatState.settled();
    const slow = holdWritesOf('slow');
    two.facts('slow');
    await vi.waitFor(() => expect(slow.begun()).toBe(true));
    one.announce('next');
    await one.ask('r1');
  });
});
