// The host outbox is the only way a host's transcript reaches the server
// (spec/01 § Host outbox): every event is kept on the host's disk until the
// server has committed it and acknowledged its position, across a restart of
// the host and a restart of the server. Real server, real host link, real
// outbox file.

import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import WebSocket from 'ws';
import { generateUserKeypair, mintDaemonKey } from '@patch/auth';
import type { WireEvent } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { createServerLink, type ServerLink } from '../../host/src/serverLink.js';
import { Outbox } from '../../host/src/outbox.js';
import { InboxCursor } from '../../host/src/inboxCursor.js';

const silent = pino({ level: 'silent' });
const HOST_ID = 'outbox-host';
const CHAT = 'c-outbox';

async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}

const say = (seq: number): WireEvent =>
  ({ type: 'chat.message', chatId: CHAT, role: 'assistant', content: `m${seq}`, seq }) as WireEvent;

describe('host outbox delivery', () => {
  let dataDir: string;
  let patchHome: string;
  let daemonKey: string;
  let server: BuiltApp | null = null;
  let port = 0;
  let link: ServerLink | null = null;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'outbox-data-'));
    patchHome = mkdtempSync(join(tmpdir(), 'outbox-home-'));
    const kp = generateUserKeypair();
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: kp });
    registry.setDaemonKey({ hostId: HOST_ID, publicKey: kp.publicKey, issuedAt: Date.now() });
    daemonKey = await mintDaemonKey({ userPrivateKey: kp.privateKey, hostId: HOST_ID, label: 't' });
  });

  afterEach(async () => {
    await link?.close();
    link = null;
    await server?.app.close();
    server = null;
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(patchHome, { recursive: true, force: true });
  });

  async function startServer(): Promise<BuiltApp> {
    const built = await buildAll({
      registry: Registry.load(dataDir),
      logger: false,
      hostAway: { graceMs: 0 },
      pushBackend: { send: async () => ({ ok: true as const }) } as never,
    });
    await built.app.listen({ port, host: '127.0.0.1' });
    port = (built.app.server.address() as AddressInfo).port;
    server = built;
    return built;
  }

  /** A host process: its outbox is read back from disk each time one starts. */
  function startHost(): { link: ServerLink; outbox: Outbox } {
    const outbox = new Outbox({ path: join(patchHome, 'outbox.jsonl'), logger: silent });
    const l = createServerLink({
      url: `ws://127.0.0.1:${port}/ws`,
      daemonKey,
      clientVersion: '0.0.0-test',
      logger: silent,
      outbox,
      inbox: new InboxCursor(join(patchHome, 'inbox.json')),
      backoffSchedule: [20],
      onAuthed: (send) =>
        send({ type: 'chat.spawned', hostId: HOST_ID, chatId: CHAT, folder: '/w' }),
    });
    link = l;
    return { link: l, outbox };
  }

  const recorded = async (built: BuiltApp): Promise<number[]> =>
    (await built.store.records.page(CHAT, { limit: 100 })).entries.map(
      (e) => (e as { seq: number }).seq,
    );

  it('keeps what a host logged while offline across a host restart, and delivers it once', async () => {
    const built = await startServer();
    // The host logs three events and stops before it ever reaches the server.
    const first = startHost();
    for (const seq of [0, 1, 2]) first.link.send(say(seq));
    expect(first.outbox.pending()).toHaveLength(3);
    await first.link.close();

    // The restarted host reads them back and delivers them.
    const second = startHost();
    expect(second.outbox.pending().map((p) => p.position)).toEqual([0, 1, 2]);
    second.link.start();
    await waitFor(() => second.outbox.pending().length === 0);
    expect(await recorded(built)).toEqual([0, 1, 2]);
    // Acknowledged on the host's disk too: a third start owes nothing.
    await second.link.close();
    expect(startHost().outbox.pending()).toEqual([]);
  });

  it('keeps what a host logged while the server was down, and delivers it when the server is back', async () => {
    await startServer();
    const host = startHost();
    host.link.start();
    await waitFor(() => host.link.isOnline());
    host.link.send(say(0));
    await waitFor(() => host.outbox.pending().length === 0);

    await server!.app.close();
    server = null;
    await waitFor(() => !host.link.isOnline());
    host.link.send(say(1));
    host.link.send(say(2));
    expect(host.outbox.pending().map((p) => p.event)).toEqual([say(1), say(2)]);

    const back = await startServer();
    await waitFor(() => host.outbox.pending().length === 0);
    expect(await recorded(back)).toEqual([0, 1, 2]);
  });

  it('a resend of what the server committed before it restarted is kept once, and acknowledged', async () => {
    await startServer();
    const host = startHost();
    host.link.start();
    await waitFor(() => host.link.isOnline());
    host.link.send(say(0));
    host.link.send(say(1));
    await waitFor(() => host.outbox.pending().length === 0);
    await host.link.close();
    await server!.app.close();
    server = null;

    // The host never heard the acknowledgement: its outbox still owes both.
    const box = join(patchHome, 'outbox.jsonl');
    const lines = readFileSync(box, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('{"p"'));
    rmSync(box);
    const replay = new Outbox({ path: box, logger: silent });
    for (const line of lines) replay.append((JSON.parse(line) as { e: WireEvent }).e);

    const back = await startServer();
    const again = startHost();
    expect(again.outbox.pending()).toHaveLength(2);
    again.link.start();
    await waitFor(() => again.outbox.pending().length === 0);
    expect(await recorded(back)).toEqual([0, 1]);
  });

  /** A host that says hello and then takes frames without ever answering: a half-open socket. */
  async function silentHost(): Promise<{ frames: Array<Record<string, unknown>>; ws: WebSocket }> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const frames: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.send(
      JSON.stringify({
        type: 'hello',
        clientType: 'host',
        clientVersion: '0.0.0-test',
        auth: daemonKey,
        protocol: WIRE_PROTOCOL_VERSION,
        outboxEpoch: 'silent',
      }),
    );
    await waitFor(() => frames.some((f) => f.type === 'auth.ok'));
    return { frames, ws };
  }

  it('refuses a transcript event sent outside the outbox, records nothing, and keeps the link', async () => {
    const built = await startServer();
    const { ws, frames } = await silentHost();
    ws.send(JSON.stringify({ type: 'chat.spawned', hostId: HOST_ID, chatId: CHAT, folder: '/w' }));
    ws.send(JSON.stringify(say(0)));
    await new Promise((r) => setTimeout(r, 300));
    expect((await built.store.records.page(CHAT, { limit: 1 })).entries).toEqual([]);
    expect(ws.readyState).toBe(WebSocket.OPEN);
    expect(frames.some((f) => f.type === 'host.outbox_ack')).toBe(false);
  });

  it('an outbox event that contradicts the record is set aside and acknowledged, and the host stays connected', async () => {
    const built = await startServer();
    const host = startHost();
    host.link.start();
    await waitFor(() => host.link.isOnline());
    host.link.send(say(0));
    await waitFor(() => host.outbox.pending().length === 0);
    expect(await recorded(built)).toEqual([0]);

    // The same seq with a different kind of entry: the record will not take it.
    host.link.send({
      type: 'chat.tool_call',
      chatId: CHAT,
      seq: 0,
      tool: 'Bash',
      args: {},
      callId: 'k',
    } as WireEvent);
    // A good entry behind it still goes.
    host.link.send(say(1));
    await waitFor(() => host.outbox.pending().length === 0);
    expect(await recorded(built)).toEqual([0, 1]);
    expect(host.link.isOnline()).toBe(true);
    const letters = readFileSync(join(dataDir, 'host-dead-letter', `${HOST_ID}.jsonl`), 'utf8')
      .trim()
      .split('\n');
    expect(letters).toHaveLength(1);
    expect(JSON.parse(letters[0]!)).toMatchObject({ frame: { type: 'chat.tool_call', seq: 0 } });
  });

  it('a planted bad frame does not make the host reconnect: one refusal, no redial loop', async () => {
    const built = await startServer();
    let connections = 0;
    built.hostLink.onStatus((s) => {
      if (s === 'online') connections += 1;
    });
    const host = startHost();
    host.link.start();
    await waitFor(() => host.link.isOnline());
    host.link.send(say(0));
    host.link.send({
      type: 'chat.tool_call',
      chatId: CHAT,
      seq: 0,
      tool: 'Bash',
      args: {},
      callId: 'k',
    } as WireEvent);
    await waitFor(() => host.outbox.pending().length === 0);
    await new Promise((r) => setTimeout(r, 1500));
    expect(connections).toBe(1);
  });

  it('server killed between taking an event and acknowledging it: no loss, no duplicate', async () => {
    const built = await startServer();
    const host = startHost();
    host.link.start();
    await waitFor(() => host.link.isOnline());
    host.link.send(say(0));
    host.link.send(say(1));
    // Taken and on the server's disk, but the acknowledgement (100ms) has not gone.
    await waitFor(async () => (await recorded(built)).length === 2);
    expect(host.outbox.pending()).toHaveLength(2);
    await server!.app.close();
    server = null;

    const back = await startServer();
    await waitFor(() => host.outbox.pending().length === 0);
    expect(await recorded(back)).toEqual([0, 1]);
  });

  it('a message sent to a host that never answers is still delivered once a real host takes the inbox after a server restart, exactly once', async () => {
    const built = await startServer();
    const { ws, frames } = await silentHost();
    built.hostLink.sendTo(HOST_ID, 'srf-1', {
      type: 'chat.input',
      chatId: CHAT,
      message: 'hello',
      localId: 'L1',
    });
    await waitFor(() => frames.some((f) => f.type === 'host.inbox'));
    // The frame went to a socket that lost it. The server dies; nothing was acknowledged.
    ws.terminate();
    await server!.app.close();
    server = null;

    await startServer();
    const applied: string[] = [];
    const cursor = new InboxCursor(join(patchHome, 'inbox.json'));
    const outbox = new Outbox({ path: join(patchHome, 'outbox.jsonl'), logger: silent });
    link = createServerLink({
      url: `ws://127.0.0.1:${port}/ws`,
      daemonKey,
      clientVersion: '0.0.0-test',
      logger: silent,
      outbox,
      inbox: cursor,
      backoffSchedule: [20],
      onFrame: (event) => {
        if (event.type === 'chat.input') applied.push(event.localId);
      },
    });
    link.start();
    await waitFor(() => applied.length === 1);
    await waitFor(() => server!.hostLink.status() === 'online');
    await new Promise((r) => setTimeout(r, 300));
    expect(applied).toEqual(['L1']);
    expect(cursor.through()).toBe(0);

    // A second restart of the server: the host acknowledged, so nothing is sent again.
    await link.close();
    await server!.app.close();
    server = null;
    const again = await startServer();
    expect(again.hostLink.status()).toBe('offline');
    const second: string[] = [];
    link = createServerLink({
      url: `ws://127.0.0.1:${port}/ws`,
      daemonKey,
      clientVersion: '0.0.0-test',
      logger: silent,
      outbox,
      inbox: new InboxCursor(join(patchHome, 'inbox.json')),
      backoffSchedule: [20],
      onFrame: (event) => {
        if (event.type === 'chat.input') second.push(event.localId);
      },
    });
    link.start();
    await waitFor(() => again.hostLink.status() === 'online');
    await new Promise((r) => setTimeout(r, 300));
    expect(second).toEqual([]);
  });

  it('a position the host already applied is acknowledged again, not applied twice, when the server sends it again', async () => {
    const built = await startServer();
    const applied: string[] = [];
    let dropAcks = true;
    const cursor = new InboxCursor(join(patchHome, 'inbox.json'));
    link = createServerLink({
      url: `ws://127.0.0.1:${port}/ws`,
      daemonKey,
      clientVersion: '0.0.0-test',
      logger: silent,
      outbox: new Outbox({ path: join(patchHome, 'outbox.jsonl'), logger: silent }),
      inbox: cursor,
      backoffSchedule: [20],
      // The host's acknowledgement is lost on the way, as on a half-open socket.
      wsFactory: (url) => {
        const ws = new WebSocket(url);
        const send = ws.send.bind(ws) as (data: string) => void;
        ws.send = ((data: string) => {
          if (dropAcks && String(data).includes('host.inbox_ack')) return;
          send(data);
        }) as typeof ws.send;
        return ws;
      },
      onFrame: (event) => {
        if (event.type === 'chat.input') applied.push(event.localId);
      },
    });
    link.start();
    await waitFor(() => built.hostLink.status() === 'online');
    built.hostLink.sendTo(HOST_ID, 'srf-1', {
      type: 'chat.input',
      chatId: CHAT,
      message: 'hello',
      localId: 'L1',
    });
    await waitFor(() => applied.length === 1);
    expect(built.hostInbox.pending(HOST_ID)).toHaveLength(1);

    // The link comes back: the server sends position 0 again, and this time the
    // acknowledgement gets through.
    dropAcks = false;
    link.dropLink();
    await waitFor(() => built.hostInbox.pending(HOST_ID).length === 0);
    expect(applied).toEqual(['L1']);
  });
});
