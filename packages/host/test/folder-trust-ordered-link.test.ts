// The folder-trust card over the real ordered link: a message frame, the card, and the answer as the next
// frame. The link applies sequenced frames one at a time, so taking the message must not wait for the answer.

import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import pino from 'pino';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createServerLink, type ServerLink } from '../src/serverLink.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { handleServerEvent } from './helpers/handleServerEvent.js';
import { memoryInbox, memoryOutbox } from './helpers/memoryOutbox.js';

const silent = pino({ level: 'silent' });
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

const until = async (pred: () => boolean, what: string, ms = 3000): Promise<void> => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function rig() {
  let link!: ServerLink;
  const seen: string[] = [];
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-trust-link-')));
  writeFileSync(join(folder, '.mcp.json'), '{}');
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-trust-link-home-'))),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => {
      seen.push(e.type);
      link?.send(e);
    },
    logger: silent,
    generateChatId: () => 'chat-1',
  });
  cleanup.push(() => daemon.shutdown());
  const chatId = await daemon.spawner.spawn({ folder });

  const wss = new WebSocketServer({ port: 0 });
  let client: WebSocket | undefined;
  const received: Array<Record<string, unknown>> = [];
  wss.on('connection', (ws) => {
    client = ws;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (msg['type'] === 'hello') {
        ws.send(
          JSON.stringify({
            type: 'auth.ok',
            protocol: 99,
            hosts: [],
            accountId: 'a',
            surfaceId: 's',
          }),
        );
        ws.send(JSON.stringify({ type: 'host.online', hostId: 'd1' }));
      } else received.push(msg);
    });
  });
  await new Promise<void>((r) => wss.on('listening', () => r()));
  cleanup.push(() => new Promise<void>((r) => wss.close(() => r())));
  link = createServerLink({
    outbox: memoryOutbox(),
    inbox: memoryInbox(),
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/ws`,
    daemonKey: 'jwt',
    clientVersion: '1.0.0',
    logger: silent,
    // What the host's router does: the frame is applied, and awaited, before the next.
    onFrame: (event, send) => handleServerEvent(event, daemon, send, silent),
  });
  cleanup.push(() => link.close());
  link.start();
  await until(() => link.isOnline(), 'the link');
  const inbox = (position: number, event: object): void =>
    client!.send(JSON.stringify({ type: 'host.inbox', epoch: 'e1', position, event }));
  const acks = () =>
    received.filter((m) => m['type'] === 'host.inbox_ack').map((m) => m['through'] as number);
  const card = () =>
    daemon.permissions
      .requestsFor(chatId)
      .find((r) => r.request.access?.request === 'folder.trust');
  return { seen, daemon, folder, chatId, inbox, acks, card, received };
}

it('takes the message at once, so the answer that follows it is applied', async () => {
  const t = await rig();
  t.inbox(0, { type: 'chat.input', chatId: t.chatId, localId: 'm1', message: 'hello' });
  await until(() => t.card() !== undefined, 'the folder-trust card');
  // The message is acknowledged as held while the card still waits.
  await until(() => t.acks().includes(0), 'the message to be acknowledged');
  expect(t.card()).toBeDefined();
  t.inbox(1, {
    type: 'chat.permission_response',
    chatId: t.chatId,
    requestId: t.card()!.requestId,
    approve: true,
    decision: 'approve',
  });
  await until(() => t.acks().includes(1), 'the answer to be applied');
  expect(t.daemon.folderTrust.isTrusted(t.folder)).toBe(true);
  expect(t.card()).toBeUndefined();
});

it('starts the turn only once the card is answered: after Trust, and after Not now', async () => {
  for (const approve of [true, false]) {
    const t = await rig();
    t.inbox(0, { type: 'chat.input', chatId: t.chatId, localId: 'm1', message: 'hello' });
    await until(() => t.acks().includes(0), 'the message to be acknowledged');
    await new Promise((r) => setTimeout(r, 150));
    expect(t.seen).not.toContain('chat.turn_started');
    expect(t.daemon.sessionTurns.promotable(t.chatId, 'm1', undefined)).toBe(true);
    t.inbox(1, {
      type: 'chat.permission_response',
      chatId: t.chatId,
      requestId: t.card()!.requestId,
      approve,
      decision: approve ? 'approve' : 'deny',
    });
    await until(() => t.seen.length > 0 && t.acks().includes(1), 'the answer');
    expect(t.daemon.folderTrust.isTrusted(t.folder)).toBe(approve);
    await until(() => t.seen.includes('chat.turn_started'), 'the turn to start');
  }
});
