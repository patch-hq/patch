// After a restart no chat is held until something opens it. What a surface asks of a chat nobody has
// opened yet must find its row, not an absence: the route, the queue's restore and a call command each
// open the chat before they read its host.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { CallRelay } from '../src/ws/call-relay.js';

const HOST = 'h1';
const CHAT = 'c-unopened';

describe('a chat nobody has opened since the server restarted', () => {
  let dir: string;
  let built: BuiltApp | null = null;
  afterEach(async () => {
    await built?.app.close();
    built = null;
    rmSync(dir, { recursive: true, force: true });
  });

  const boot = async (user: ReturnType<typeof generateUserKeypair>) => {
    const registry = Registry.load(dir);
    if (!registry.getAccount()) registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: HOST, publicKey: user.publicKey, issuedAt: Date.now() });
    registry.upsertSurface({ surfaceId: 'srf', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    return buildAll({
      registry,
      logger: false,
      pushBackend: { send: async () => ({ ok: true }) } as never,
    });
  };

  it('is found by a route, and its host is known when the request goes out', async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-unopened-'));
    const user = generateUserKeypair();
    built = await boot(user);
    await built.hostLink.injectHostEvent({
      type: 'chat.spawned',
      hostId: HOST,
      chatId: CHAT,
      folder: '/w',
    } as WireEvent);
    await built.chatState.settled();
    await built.app.close();

    built = await boot(user);
    expect(built.chatState.held(CHAT)).toBeUndefined();
    const hostWhenSent: Array<string | undefined> = [];
    vi.spyOn(built.hostLink, 'send').mockImplementation(() => {
      hostWhenSent.push(built!.chatState.held(CHAT)?.hostId);
      return true;
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web',
      label: 'b',
    });
    const res = await built.app.inject({
      method: 'POST',
      url: `/api/chats/${CHAT}/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    });
    expect(res.statusCode).toBe(200);
    expect(hostWhenSent).toEqual([HOST]);
  });

  it('is reported as not there when no row exists, not as an empty answer', async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-unopened-'));
    const user = generateUserKeypair();
    built = await boot(user);
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf',
      surfaceKind: 'web',
      label: 'b',
    });
    const res = await built.app.inject({
      method: 'POST',
      url: `/api/chats/never-existed/archive`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { archived: true },
    });
    expect(res.statusCode).toBe(404);
  });

  it('takes a call command by way of its host, read from the roster', async () => {
    const sendToHost = vi.fn(() => true);
    const relay = new CallRelay({
      isConnected: () => true,
      hostOfChat: async (chatId: string) => (chatId === CHAT ? HOST : undefined),
      sendToHost,
      sendToAll: () => undefined,
      logger: { warn: () => undefined, error: () => undefined },
    } as never);
    const ack = await relay.command({ surfaceId: 'srf', surfaceKind: 'web' }, {
      type: 'call.command',
      requestId: 'r1',
      op: 'end',
      chatId: CHAT,
    } as never);
    expect(ack).toEqual({ type: 'call.ack', requestId: 'r1' });
    expect(sendToHost).toHaveBeenCalledWith(HOST, 'srf', expect.objectContaining({ chatId: CHAT }));
  });

  it('says later, and acks nothing, for a command whose host link is down', async () => {
    const relay = new CallRelay({
      isConnected: () => true,
      hostOfChat: async () => HOST,
      sendToHost: () => false,
      sendToAll: () => undefined,
      logger: { warn: () => undefined, error: () => undefined },
    } as never);
    const answer = await relay.command({ surfaceId: 'srf', surfaceKind: 'web' }, {
      type: 'call.command',
      requestId: 'r2',
      op: 'end',
      chatId: CHAT,
    } as never);
    expect(answer).toBe('later');
  });
});
