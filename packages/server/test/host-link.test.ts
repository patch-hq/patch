// Tests for the INBOUND host link. The host connects into the server and
// its authenticated socket is handed to the link via `attach`. The link owns
// that socket: frames in → onEvent, attach/detach → online/offline, an outbox
// position is acknowledged only when it was recorded, and what a person says to a
// host goes through the numbered, persisted inbox.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket as WsClient, type WebSocket } from 'ws';
import pino from 'pino';
import { encode, decode, type WireEvent } from '@patch/wire';
import { InboundHostLink } from '../src/host-link.js';
import { OUTBOX_ACK_DELAY_MS } from '../src/host-socket.js';
import {
  HOST_LINK_GRACE_MS,
  HOST_PING_INTERVAL_MS,
  HOST_SILENCE_TIMEOUT_MS,
} from '../src/host-away.js';
import { EPOCH, memoryIngest, newLink } from './host-link-fixture.js';
import { HostInbox } from '../src/host-inbox.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const silentLogger = pino({ level: 'silent' });

/**
 * Minimal fake WebSocket — an EventEmitter with `send`/`close`, duck-typed
 * enough for InboundHostLink's internal usage (`.on('message'|'close'|
 * 'error')`, `.send()`, `.close()`). Lets us drive edge cases (throwing
 * close(), array-fragmented message payloads, socket error events) that are
 * awkward to force through a real 'ws' socket pair.
 */
class FakeSocket extends EventEmitter {
  sent: unknown[] = [];
  closeShouldThrow = false;
  readonly OPEN = 1;
  readyState = 1;
  /** What the host does with a protocol ping. */
  onPing: () => void = () => {};
  send(data: unknown): void {
    this.sent.push(data);
  }
  ping(): void {
    this.onPing();
  }
  terminate(): void {
    this.readyState = 3;
    this.emit('close', 1006, Buffer.from(''));
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((f) => JSON.parse(String(f)) as Record<string, unknown>);
  }
  close(code = 1000, reason = ''): void {
    if (this.closeShouldThrow) throw new Error('fake close failure');
    this.emit('close', code, Buffer.from(reason));
  }
}
function fakeSocket(): FakeSocket {
  return new FakeSocket();
}

/**
 * Spin up a throwaway WS server whose accepted server-side socket we hand to
 * the InboundHostLink (simulating what the hello gate does), plus a client
 * socket that stands in for the host process.
 */
interface Pair {
  server: WebSocket; // server-side socket (attached to the link)
  client: WsClient; // host-side socket
}

async function makePair(
  wss: WebSocketServer,
  url: string,
  clientOpts: { autoPong?: boolean } = {},
): Promise<Pair> {
  const serverSocketPromise = new Promise<WebSocket>((resolve) => {
    wss.once('connection', (ws) => resolve(ws));
  });
  const client = new WsClient(url, clientOpts);
  await new Promise<void>((resolve, reject) => {
    client.once('open', () => resolve());
    client.once('error', reject);
  });
  const server = await serverSocketPromise;
  return { server, client };
}

describe('InboundHostLink', () => {
  it('gives a frame that names no host to a linked one, not to the last to attach once that has gone', () => {
    const link = newLink();
    const [stays, leaves] = [fakeSocket(), fakeSocket()];
    link.attach(stays as unknown as WebSocket, 'd1', EPOCH);
    link.attach(leaves as unknown as WebSocket, 'd2', EPOCH);
    expect(link.hostId()).toBe('d2');
    leaves.terminate();
    expect(link.hostId()).toBe('d1');
    stays.sent.length = 0;
    const sent = link.send('srf-1', {
      type: 'patch.voice.turn_check_request',
      requestId: 'r1',
      audioBase64: 'AAEC',
    });
    expect(sent).toBe(true);
    expect(stays.frames().map((f) => f['type'])).toEqual(['patch.voice.turn_check_request']);
  });

  it('says which host an unaddressed frame is for, sending nothing, and none when there is none', () => {
    const link = newLink();
    const ask = {
      type: 'patch.voice.turn_check_request',
      requestId: 'r1',
      audioBase64: 'AAEC',
    } as const;
    expect(link.hostFor(ask)).toEqual({ hostId: null });
    link.attach(fakeSocket() as unknown as WebSocket, 'd1', EPOCH);
    link.attach(fakeSocket() as unknown as WebSocket, 'd2', EPOCH);
    expect(link.hostFor(ask)).toEqual({ hostId: 'd2' });
    expect(link.hostFor({ ...ask, hostId: 'd1' } as never)).toEqual({ hostId: 'd1' });
  });

  it('tells the watcher each frame it puts on a socket, and none that did not go', () => {
    const link = newLink();
    const seen: string[] = [];
    link.watchSent((event) => seen.push(event.type));
    const event = {
      type: 'patch.voice.turn_check_request',
      requestId: 'r1',
      audioBase64: 'AAEC',
    } as const;
    link.sendTo('d1', 'srf-1', event);
    expect(seen).toEqual([]);
    link.attach(fakeSocket() as unknown as WebSocket, 'd1', EPOCH);
    link.sendTo('d1', 'srf-1', event);
    expect(seen).toContain('patch.voice.turn_check_request');
  });

  let http: HttpServer;
  let wss: WebSocketServer;
  let url: string;
  let link: InboundHostLink | undefined;
  const sockets: WsClient[] = [];

  beforeEach(async () => {
    http = createServer();
    wss = new WebSocketServer({ server: http });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve()));
    const addr = http.address() as AddressInfo;
    url = `ws://127.0.0.1:${addr.port}`;
    link = undefined;
    sockets.length = 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (link) await link.close();
    for (const s of sockets) {
      if (s.readyState === s.OPEN) s.close();
    }
    wss.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  it('marks a silent host offline from missed pongs, without waiting for a close', async () => {
    link = newLink({ keepalive: { pingIntervalMs: 30, pongTimeoutMs: 100 } });
    // A lid-closed laptop: the TCP link stays open but nothing answers pings.
    const serverSocketPromise = new Promise<WebSocket>((resolve) => {
      wss.once('connection', (ws) => resolve(ws));
    });
    const client = new WsClient(url, { autoPong: false });
    sockets.push(client);
    await new Promise<void>((resolve) => client.once('open', () => resolve()));
    link.attach(await serverSocketPromise, 'd1', EPOCH);
    expect(link.isOnline('d1')).toBe(true);
    await waitFor(() => !link!.isOnline('d1'), 2000);
  });

  it('drops a silent host so its chats read offline within 15 s end to end', () => {
    expect(
      HOST_SILENCE_TIMEOUT_MS + HOST_PING_INTERVAL_MS + HOST_LINK_GRACE_MS,
    ).toBeLessThanOrEqual(15_000);
  });

  it('a pong that is late but inside the silence timeout never drops the host', async () => {
    vi.useFakeTimers();
    link = newLink({ keepalive: { pingIntervalMs: 20, pongTimeoutMs: 300 } });
    const statuses: string[] = [];
    link.onHostStatus((_h, st) => statuses.push(st));
    const host = fakeSocket();
    // Answers every ping, but 150 ms late, like a host stalled by load.
    host.onPing = () => void setTimeout(() => host.emit('pong'), 150);
    link.attach(host as unknown as WebSocket, 'd1', EPOCH);
    await vi.advanceTimersByTimeAsync(900);
    expect(link.isOnline('d1')).toBe(true);
    expect(statuses).toEqual(['online']);
  });

  it('a stall in the server itself never counts as the host being silent', async () => {
    vi.useFakeTimers();
    link = newLink({ keepalive: { pingIntervalMs: 20, pongTimeoutMs: 100 } });
    const host = fakeSocket();
    host.onPing = () => void queueMicrotask(() => host.emit('pong'));
    link.attach(host as unknown as WebSocket, 'd1', EPOCH);
    // The whole loop is busy for 400 ms: no tick runs and no pong is read.
    vi.setSystemTime(Date.now() + 400);
    await vi.advanceTimersByTimeAsync(150);
    expect(link.isOnline('d1')).toBe(true);
  });

  it('keeps a responsive host online across many ping intervals', async () => {
    vi.useFakeTimers();
    link = newLink({ keepalive: { pingIntervalMs: 30, pongTimeoutMs: 100 } });
    const host = fakeSocket();
    host.onPing = () => void queueMicrotask(() => host.emit('pong'));
    link.attach(host as unknown as WebSocket, 'd1', EPOCH);
    await vi.advanceTimersByTimeAsync(400);
    expect(link.isOnline('d1')).toBe(true);
  });

  it('onStatus unsubscribe stops further delivery', async () => {
    link = newLink();
    const statuses: string[] = [];
    const unsub = link.onStatus((s) => statuses.push(s));
    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    link.attach(server, 'd1', EPOCH);
    unsub();
    client.close();
    await waitFor(() => link!.status() === 'offline', 1000);
    expect(statuses).toEqual(['online']); // offline transition not delivered — unsubscribed
  });

  it('is offline until a socket is attached, then online', async () => {
    link = newLink();
    expect(link.status()).toBe('offline');

    const statuses: string[] = [];
    link.onStatus((s) => statuses.push(s));

    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    link.attach(server, 'd1', EPOCH);

    expect(link.status()).toBe('online');
    expect(statuses).toEqual(['online']);
  });

  it('one throwing event handler neither starves the others nor escapes the socket listener', async () => {
    link = newLink();
    const received: WireEvent[] = [];
    link.onEvent(() => {
      throw new Error('handler blew up');
    });
    link.onEvent((e) => {
      received.push(e);
    });
    const fs = fakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const frame = encode({ type: 'host.restarting', hostId: 'd1', reason: 'restart' } as WireEvent);
    expect(() => fs.emit('message', Buffer.from(frame))).not.toThrow();
    await waitFor(() => received.length === 1, 1000);
    expect(received.map((e) => e.type)).toContain('host.restarting');
    // The in-process stand-in behaves the same.
    const inproc = new InProcessHostLink();
    const seen: WireEvent[] = [];
    inproc.onEvent(() => {
      throw new Error('handler blew up');
    });
    inproc.onEvent((e) => {
      seen.push(e);
    });
    expect(() => inproc.injectHostEvent({ type: 'host.online', hostId: 'd1' })).not.toThrow();
    await inproc.emit({ type: 'host.restarting', hostId: 'd1', reason: 'restart' });
    expect(seen).toHaveLength(2);
  });

  it('onEvent unsubscribe stops further delivery', () => {
    link = newLink();
    const received: WireEvent[] = [];
    const unsub = link.onEvent((e) => {
      received.push(e);
    });
    link.injectHostEvent({ type: 'host.online', hostId: 'd1' });
    unsub();
    link.injectHostEvent({ type: 'host.online', hostId: 'd1' });
    expect(received).toHaveLength(1);
  });

  it('feeds frames arriving on the host socket to onEvent', async () => {
    link = newLink();
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });

    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    link.attach(server, 'd1', EPOCH);

    client.send(
      encode({ type: 'host.restarting', hostId: 'd1', reason: 'restart' } satisfies WireEvent),
    );
    await waitFor(() => received.length === 1, 1000);
    expect(received[0]?.type).toBe('host.restarting');
  });

  it('takes an outbox frame as the event it carries, then acknowledges its position', async () => {
    link = newLink();
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });
    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    const acks: unknown[] = [];
    client.on('message', (raw) => acks.push(JSON.parse(String(raw))));
    link.attach(server, 'd1', EPOCH);

    const say = (seq: number) =>
      ({
        type: 'chat.message',
        chatId: 'c1',
        role: 'assistant',
        content: `m${seq}`,
        seq,
      }) as WireEvent;
    client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(1) }));
    client.send(JSON.stringify({ type: 'host.outbox', position: 1, event: say(2) }));
    await waitFor(() => acks.length === 1, 1000);
    expect(received.map((e) => (e as { seq: number }).seq)).toEqual([1, 2]);
    // One acknowledgement for the burst.
    expect(acks).toEqual([{ type: 'host.outbox_ack', through: 1 }]);
  });

  it('sends a live request to an attached host as it is, outside the inbox', async () => {
    link = newLink();
    const { server, client } = await makePair(wss, url);
    sockets.push(client);

    const got: WireEvent[] = [];
    client.on('message', (raw) => got.push(decode(raw as Buffer)));

    link.attach(server, 'd1', EPOCH);
    link.send('srf-1', { type: 'chat.stop_request', chatId: 'c1' });

    await waitFor(() => got.length === 1, 1000);
    expect(got[0]?.type).toBe('chat.stop_request');
  });

  // Todoist: "question answers for chats on the Mac go to Hetzner and are lost".
  // A `chat.permission_response` is routed by its chatId like any other chat
  // frame; one without it falls to the Manager host, which has no such pending
  // request, so the answer to a non-home chat vanished.
  it("routes a chat.permission_response to the chat's host, not home, and only when it names the chat", async () => {
    link = newLink({
      resolveChatHost: (chatId) => (chatId === 'c-mac' ? 'd-mac' : 'd-home'),
      registeredHostIds: () => ['d-home', 'd-mac'],
    });
    const mac = await makePair(wss, url);
    const home = await makePair(wss, url);
    sockets.push(mac.client, home.client);
    const gotMac: WireEvent[] = [];
    const gotHome: WireEvent[] = [];
    mac.client.on('message', (raw) => gotMac.push(decode(raw as Buffer)));
    home.client.on('message', (raw) => gotHome.push(decode(raw as Buffer)));
    link.attach(mac.server, 'd-mac', EPOCH);
    link.attach(home.server, 'd-home', EPOCH);

    link.send('srf-1', {
      type: 'chat.permission_response',
      chatId: 'c-mac',
      requestId: 'req-1',
      approve: true,
    });
    await waitFor(() => gotMac.length === 1, 1000);
    expect(gotMac[0]).toMatchObject({
      type: 'host.inbox',
      event: { type: 'chat.permission_response', requestId: 'req-1' },
    });
    expect(gotHome).toHaveLength(0);
  });

  const say = (seq: number): WireEvent =>
    ({
      type: 'chat.message',
      chatId: 'c1',
      role: 'assistant',
      content: `m${seq}`,
      seq,
    }) as WireEvent;

  /** Everything the host sent before this has been handled once a frame sent after it has. */
  async function roundTrip(l: InboundHostLink, client: WsClient): Promise<void> {
    let seen = false;
    l.onEvent((e) => {
      if (e.type === 'host.restarting') seen = true;
    });
    client.send(encode({ type: 'host.restarting', hostId: 'd1', reason: 'restart' } as WireEvent));
    await waitFor(() => seen, 1000);
  }

  async function attached(l: InboundHostLink, id = 'd1') {
    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    const frames: Array<Record<string, unknown>> = [];
    client.on('message', (raw) => frames.push(JSON.parse(String(raw))));
    l.attach(server, id, EPOCH);
    return { server, client, frames };
  }

  it('a frame the gate refuses is never logged at error, which would auto-file it as a Patch bug', async () => {
    const errors: string[] = [];
    const logger = { ...silentLogger, error: (_o: unknown, m?: string) => errors.push(m ?? '') };
    link = newLink({ logger: logger as never });
    const { client, frames } = await attached(link);
    client.send(JSON.stringify({ type: 'chat.stop_request', chatId: 'c1' }));
    await roundTrip(link, client);
    expect(errors).toEqual([]);
    expect(frames.filter((f) => f.type === 'host.outbox_ack')).toEqual([]);
  });

  describe('host outbox: what is acknowledged', () => {
    it('acknowledges a position only once the record has answered for every position below it', async () => {
      vi.useFakeTimers();
      link = newLink();
      let answer!: () => void;
      link.onEvent((e) =>
        (e as { seq?: number }).seq === 0 ? new Promise<void>((r) => (answer = r)) : undefined,
      );
      const host = fakeSocket();
      link.attach(host as unknown as WebSocket, 'd1', EPOCH);
      const acks = () => host.frames().filter((f) => f.type === 'host.outbox_ack');
      host.emit(
        'message',
        Buffer.from(JSON.stringify({ type: 'host.outbox', position: 0, event: say(0) })),
      );
      host.emit(
        'message',
        Buffer.from(JSON.stringify({ type: 'host.outbox', position: 1, event: say(1) })),
      );
      await vi.advanceTimersByTimeAsync(3 * OUTBOX_ACK_DELAY_MS);
      expect(acks()).toEqual([]);
      answer();
      await vi.advanceTimersByTimeAsync(3 * OUTBOX_ACK_DELAY_MS);
      expect(acks()).toEqual([{ type: 'host.outbox_ack', through: 1 }]);
    });

    it('refuses a transcript event sent outside the outbox without closing the link', async () => {
      link = newLink();
      const received: WireEvent[] = [];
      link.onEvent((e) => void received.push(e));
      const { client } = await attached(link);
      client.send(JSON.stringify(say(1)));
      client.send(
        JSON.stringify({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 2, delta: 'y' }),
      );
      await waitFor(() => received.length === 1, 1000);
      expect(received.map((e) => e.type)).toEqual(['chat.message_delta']);
      expect(link.isOnline('d1')).toBe(true);
    });

    it('lets a live-only frame through on its own', async () => {
      link = newLink();
      const received: WireEvent[] = [];
      link.onEvent((e) => {
        received.push(e);
      });
      const { client } = await attached(link);
      client.send(
        JSON.stringify({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 2, delta: 'y' }),
      );
      await waitFor(() => received.length === 1, 1000);
      expect(received.map((e) => e.type)).toEqual(['chat.message_delta']);
    });

    /** Sets up a link whose dead letters go to a folder; returns what was set aside. */
    function withDeadLetters() {
      const dir = mkdtempSync(join(tmpdir(), 'patch-dead-'));
      const ingest = memoryIngest({ dataDir: dir });
      const aside = (host: string): Array<{ position: number; why: string; frame: unknown }> => {
        const f = join(dir, 'host-dead-letter', `${host}.jsonl`);
        return existsSync(f)
          ? readFileSync(f, 'utf8')
              .trim()
              .split('\n')
              .map((l) => JSON.parse(l))
          : [];
      };
      return { ingest, aside, dir };
    }

    it('sets aside a frame the record refuses, acknowledges its position, and the link carries on', async () => {
      const { ingest, aside, dir } = withDeadLetters();
      const told: Array<{ hostId: string; chatId?: string; message: string }> = [];
      link = newLink({
        ingest,
        chatName: () => 'Plans',
        hostName: () => 'Mac',
        onRefused: (r) => told.push(r),
      });
      link.onEvent((e) => ((e as { seq?: number }).seq === 2 ? 'refused' : undefined));
      const events: WireEvent[] = [];
      link.onEvent((e) => void events.push(e));
      const { client, frames } = await attached(link);
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(1) }));
      client.send(JSON.stringify({ type: 'host.outbox', position: 1, event: say(2) }));
      client.send(JSON.stringify({ type: 'host.outbox', position: 2, event: say(3) }));
      client.send(JSON.stringify({ type: 'host.outbox', position: 3, event: say(2) }));
      await waitFor(
        () => frames.some((f) => f.type === 'host.outbox_ack' && (f.through as number) === 3),
        2000,
      );
      expect(link.isOnline('d1')).toBe(true);
      expect(aside('d1').map((a) => a.position)).toEqual([1, 3]);
      // The bell says it once per chat on the link, in plain words; the chat itself is told nothing.
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ hostId: 'd1', chatId: 'c1' });
      expect(told[0]?.message).toMatch(/^Mac sent updates for Plans\. They were set aside: /);
      expect(events.some((e) => e.type === 'chat.error')).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    });

    it('does not refuse the same frame again when the host resends it', async () => {
      const { ingest, aside, dir } = withDeadLetters();
      link = newLink({ ingest });
      link.onEvent((e) => ((e as { seq?: number }).seq === 2 ? 'refused' : undefined));
      const { client, frames } = await attached(link);
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(2) }));
      await waitFor(() => frames.some((f) => f.type === 'host.outbox_ack'), 1000);
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(2) }));
      await waitFor(() => frames.filter((f) => f.type === 'host.outbox_ack').length === 2, 1000);
      expect(aside('d1')).toHaveLength(1);
      rmSync(dir, { recursive: true, force: true });
    });

    it('sets aside a frame a handler threw on, and a chat that lives on another host, each acknowledged', async () => {
      const { ingest, aside, dir } = withDeadLetters();
      link = newLink({
        ingest,
        resolveChatHost: (chatId) => (chatId === 'thread_manager' ? 'd-manager' : null),
      });
      link.onEvent((e) => {
        if ((e as { content?: string }).content === 'boom') throw new Error('boom');
      });
      const { client, frames } = await attached(link, 'd-other');
      client.send(
        JSON.stringify({ type: 'host.outbox', position: 0, event: { ...say(1), content: 'boom' } }),
      );
      client.send(
        JSON.stringify({
          type: 'host.outbox',
          position: 1,
          event: { ...say(2), chatId: 'thread_manager' },
        }),
      );
      await waitFor(
        () => frames.some((f) => f.type === 'host.outbox_ack' && (f.through as number) === 1),
        2000,
      );
      expect(aside('d-other').map((a) => a.position)).toEqual([0, 1]);
      expect(link.isOnline('d-other')).toBe(true);
      rmSync(dir, { recursive: true, force: true });
    });

    it('acknowledges nothing at or past a frame it could neither keep nor set aside, and takes no more on that socket', async () => {
      vi.useFakeTimers();
      const { ingest, dir } = withDeadLetters();
      // The dead-letter folder cannot be made: a file stands where it should be.
      writeFileSync(join(dir, 'host-dead-letter'), 'not a folder');
      link = newLink({ ingest, deadLetterRetryBaseMs: 1 });
      link.onEvent((e) => ((e as { seq?: number }).seq === 7 ? 'refused' : undefined));
      const events: WireEvent[] = [];
      link.onEvent((e) => void events.push(e));
      const host = fakeSocket();
      link.attach(host as unknown as WebSocket, 'd1', EPOCH);
      let closed = false;
      host.once('close', () => (closed = true));
      for (const position of [6, 7, 8]) {
        host.emit(
          'message',
          Buffer.from(JSON.stringify({ type: 'host.outbox', position, event: say(position) })),
        );
      }
      await vi.advanceTimersByTimeAsync(250);
      expect(closed).toBe(true);
      // No position from 7 up is acknowledged or taken.
      expect(host.frames().filter((f) => f.type === 'host.outbox_ack')).toEqual([]);
      expect(ingest.alreadyTaken('d1', 7)).toBe(false);
      expect(ingest.alreadyTaken('d1', 8)).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    });

    it('holds the drop back, doubling, while the dead-letter file stays unwritable', async () => {
      const { ingest, dir } = withDeadLetters();
      writeFileSync(join(dir, 'host-dead-letter'), 'not a folder');
      link = newLink({ ingest, deadLetterRetryBaseMs: 150 });
      link.onEvent((e) => ((e as { seq?: number }).seq === 7 ? 'refused' : undefined));
      const dropAfter = async (): Promise<number> => {
        const { client } = await attached(link);
        const t0 = Date.now();
        const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
        client.send(JSON.stringify({ type: 'host.outbox', position: 7, event: say(7) }));
        await closed;
        return Date.now() - t0;
      };
      const first = await dropAfter();
      const second = await dropAfter();
      expect(first).toBeGreaterThanOrEqual(130);
      expect(second).toBeGreaterThanOrEqual(280);
      rmSync(dir, { recursive: true, force: true });
    });

    it('any position at or below the highest taken is a resend, whatever its type; a new epoch counts again', () => {
      const { ingest, dir } = withDeadLetters();
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 8);
      expect(ingest.alreadyTaken('d1', 7)).toBe(true);
      expect(ingest.alreadyTaken('d1', 8)).toBe(true);
      expect(ingest.alreadyTaken('d1', 9)).toBe(false);
      ingest.beginOutbox('d1', 'e2');
      expect(ingest.alreadyTaken('d1', 8)).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    });

    it('tells the account about a refusal with no chat', async () => {
      const { ingest, dir } = withDeadLetters();
      const told: Array<{ chatId?: string; message: string }> = [];
      link = newLink({ ingest, onRefused: (r) => told.push(r) });
      const { client, frames } = await attached(link);
      client.send(
        JSON.stringify({ type: 'host.outbox', position: 0, event: { type: 'chat.message' } }),
      );
      client.send(JSON.stringify('not an event at all'));
      await waitFor(() => frames.some((f) => f.type === 'host.outbox_ack'), 1000);
      await waitFor(() => told.length === 2, 1000);
      expect(told.every((t) => t.chatId === undefined && t.message.length > 0)).toBe(true);
      rmSync(dir, { recursive: true, force: true });
    });

    it('sets aside an outbox frame that is not a valid event, and acknowledges it', async () => {
      const { ingest, aside, dir } = withDeadLetters();
      link = newLink({ ingest });
      const { client, frames } = await attached(link);
      client.send(
        JSON.stringify({ type: 'host.outbox', position: 0, event: { type: 'chat.message' } }),
      );
      await waitFor(() => frames.some((f) => f.type === 'host.outbox_ack'), 1000);
      expect(aside('d1')).toHaveLength(1);
      rmSync(dir, { recursive: true, force: true });
    });

    it('says a resent position was recorded without running it again', async () => {
      link = newLink();
      const received: WireEvent[] = [];
      link.onEvent((e) => {
        received.push(e);
      });
      const { client, frames } = await attached(link);
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(1) }));
      await waitFor(() => frames.some((f) => f.type === 'host.outbox_ack'), 1000);
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(1) }));
      await waitFor(() => frames.filter((f) => f.type === 'host.outbox_ack').length === 2, 1000);
      expect(received).toHaveLength(1);
    });

    it('acknowledges nothing and drops the link when the record cannot be made durable', async () => {
      link = newLink();
      link.onEvent(() => Promise.reject(new Error('disk full')));
      const { client, frames } = await attached(link);
      const closed = new Promise<number>((resolve) =>
        client.once('close', (code) => resolve(code)),
      );
      client.send(JSON.stringify({ type: 'host.outbox', position: 0, event: say(1) }));
      expect(await closed).toBe(1011);
      expect(frames).toEqual([]);
    });
  });

  describe('host inbox: what a person said', () => {
    const input = (localId: string, chatId = 'c1'): WireEvent => ({
      type: 'chat.input',
      chatId,
      message: `m-${localId}`,
      localId,
    });

    it('writes a message to the inbox before sending it, with its position', async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({ inbox, resolveChatHost: () => 'd1' });
      const { frames } = await attached(link);
      link.send('srf-1', input('L1'));
      expect(inbox.pending('d1').map((e) => e.position)).toEqual([0]);
      await waitFor(() => frames.length === 1, 1000);
      expect(frames[0]).toMatchObject({
        type: 'host.inbox',
        epoch: inbox.epochOf('d1'),
        position: 0,
        event: { type: 'chat.input', localId: 'L1' },
      });
    });

    it('sends it again until the host acknowledges, and then stops', async () => {
      vi.useFakeTimers();
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({ inbox, resolveChatHost: () => 'd1', inboxResendMs: 30 });
      const host = fakeSocket();
      link.attach(host as unknown as WebSocket, 'd1', EPOCH);
      link.send('srf-1', input('L1'));
      // A host that took the first frame and lost it: nothing came back.
      await vi.advanceTimersByTimeAsync(100);
      expect(host.frames().length).toBeGreaterThanOrEqual(3);
      host.emit(
        'message',
        Buffer.from(
          JSON.stringify({ type: 'host.inbox_ack', epoch: inbox.epochOf('d1'), through: 0 }),
        ),
      );
      await vi.advanceTimersByTimeAsync(30);
      expect(inbox.pending('d1')).toHaveLength(0);
      const seen = host.frames().length;
      await vi.advanceTimersByTimeAsync(150);
      expect(host.frames().length).toBe(seen);
    });

    it('holds a message for a host that is away, and sends it when the host attaches', async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({ inbox, resolveChatHost: () => 'd1' });
      link.send('srf-1', input('L1'));
      link.send('srf-1', input('L2'));
      const { frames } = await attached(link);
      await waitFor(() => frames.length === 2, 1000);
      expect(frames.map((f) => (f.event as { localId: string }).localId)).toEqual(['L1', 'L2']);
      expect(frames.map((f) => f.position)).toEqual([0, 1]);
    });

    it('refuses a message it cannot write, sends nothing, and says so to the caller', async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      inbox.append = () => {
        throw new Error('disk full');
      };
      link = newLink({ inbox, resolveChatHost: () => 'd1' });
      const { client, frames } = await attached(link);
      expect(() => link!.send('srf-1', input('L1'))).toThrow('disk full');
      await roundTrip(link, client);
      expect(frames).toEqual([]);
    });

    it('does not hold a live request for an away host, and says it was not sent', async () => {
      const warned: string[] = [];
      const logger = { ...silentLogger, warn: (o: unknown, m?: string) => warned.push(m ?? '') };
      const inbox = new HostInbox({ logger: silentLogger });
      link = new InboundHostLink({
        logger: logger as never,
        inbox,
        ingest: memoryIngest(),
        resolveChatHost: () => 'd1',
      });
      link.send('srf-1', { type: 'chat.stop_request', chatId: 'c1' });
      expect(inbox.pending('d1')).toEqual([]);
      expect(warned.some((m) => m.includes('not sent'))).toBe(true);
      const { client, frames } = await attached(link);
      await roundTrip(link, client);
      expect(frames).toEqual([]);
    });

    it('tells the surface at once, and holds nothing, when it cannot know which host a chat is on', async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({
        inbox,
        resolveChatHost: () => null,
        registeredHostIds: () => ['d-home', 'd-other'],
        hostName: (id) => (id === 'd-home' ? 'Hetzner' : 'Tom’s Mac'),
      });
      const events: WireEvent[] = [];
      link.onEvent((e) => void events.push(e));
      expect(link.send('srf-1', input('L1', 'unknown-chat'))).toBe(false);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'chat.error',
        chatId: 'unknown-chat',
        error: { code: 'daemon_unavailable' },
        rejectedLocalId: 'L1',
        forSurfaceId: 'srf-1',
      });
      expect(inbox.pending('d-home')).toEqual([]);
      expect(inbox.pending('d-other')).toEqual([]);
    });

    it('says which host a frame is for without telling any surface or holding anything', () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({
        inbox,
        resolveChatHost: () => null,
        registeredHostIds: () => ['d-home', 'd-other'],
      });
      const events: WireEvent[] = [];
      link.onEvent((e) => void events.push(e));
      expect(link.hostFor(input('L1', 'unknown-chat'))).toMatchObject({
        hostId: null,
        notice: expect.stringContaining('not known'),
      });
      expect(events).toEqual([]);
      expect(inbox.pending('d-home')).toEqual([]);
    });

    it('tells the surface, naming the message, when no host is registered at all', () => {
      link = newLink({ resolveChatHost: () => null, registeredHostIds: () => [] });
      const events: WireEvent[] = [];
      link.onEvent((e) => void events.push(e));
      expect(link.send('srf-1', input('L1', 'c1'))).toBe(false);
      expect(events).toEqual([
        expect.objectContaining({
          type: 'chat.error',
          chatId: 'c1',
          error: expect.objectContaining({ code: 'daemon_unavailable' }),
          rejectedLocalId: 'L1',
          forSurfaceId: 'srf-1',
        }),
      ]);
    });

    it("with one registered host, an unresolved chat is that host's", async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({
        inbox,
        resolveChatHost: () => null,
        registeredHostIds: () => ['d1'],
      });
      link.send('srf-1', input('L1'));
      expect(inbox.pending('d1').map((e) => (e.event as { localId: string }).localId)).toEqual([
        'L1',
      ]);
    });

    it('forgetting a host discards what was owed to it', async () => {
      const inbox = new HostInbox({ logger: silentLogger });
      link = newLink({ inbox, resolveChatHost: () => 'd1' });
      link.send('srf-1', input('L1'));
      link.forget('d1');
      expect(inbox.pending('d1')).toEqual([]);
    });
  });

  it('goes offline when the host socket closes', async () => {
    link = newLink();
    const statuses: string[] = [];
    link.onStatus((s) => statuses.push(s));

    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    link.attach(server, 'd1', EPOCH);
    expect(link.status()).toBe('online');

    client.close();
    await waitFor(() => link!.status() === 'offline', 1000);
    expect(statuses).toEqual(['online', 'offline']);
  });

  it('closes the previous socket when the SAME host re-attaches', async () => {
    link = newLink();
    const p1 = await makePair(wss, url);
    const p2 = await makePair(wss, url);
    sockets.push(p1.client, p2.client);

    link.attach(p1.server, 'd1', EPOCH);
    const firstClosed = new Promise<void>((resolve) => p1.client.once('close', () => resolve()));

    link.attach(p2.server, 'd1', EPOCH);
    await firstClosed; // previous host socket was closed
    expect(link.status()).toBe('online');
  });

  it('re-attach with a DIFFERENT socket for the same host fires a genuine offline->online cycle', () => {
    // The reported bug: a host process crashes and a new process for the
    // SAME hostId reconnects fast. attach() used to swap `link.socket`
    // in-place without ever calling setStatus('offline'), so the trailing
    // setStatus('online') at the end of attach() was a no-op (already
    // online) and `onHostStatus` handlers never fired for 'offline' — which
    // is exactly what left `resolveInFlightChatsOnHostOffline` in
    // ws-hub.ts unfired, stranding any chat that was running on the dead
    // process. A real offline->online cycle must be observable here.
    link = newLink();
    const transitions: Array<[string, 'online' | 'offline']> = [];
    link.onHostStatus((hostId, s) => transitions.push([hostId, s]));

    const first = fakeSocket();
    link.attach(first as unknown as WebSocket, 'd1', EPOCH);
    expect(transitions).toEqual([['d1', 'online']]);

    const second = fakeSocket();
    link.attach(second as unknown as WebSocket, 'd1', EPOCH); // simulates crash + fast reconnect

    // A genuine offline->online cycle around the second attach, not silence.
    expect(transitions).toEqual([
      ['d1', 'online'],
      ['d1', 'offline'],
      ['d1', 'online'],
    ]);
    expect(link.status()).toBe('online');
  });

  it('terminateHostSocket severs the live socket and goes offline', async () => {
    link = newLink();
    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    link.attach(server, 'd1', EPOCH);

    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
    expect(link.terminateHostSocket()).toBe(true);
    await closed;
    expect(link.status()).toBe('offline');
    expect(link.terminateHostSocket()).toBe(false); // nothing live now
  });

  it('attach() after close() just closes the incoming socket and stays offline', async () => {
    link = newLink();
    await link.close();
    const fs = fakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    expect(link.status()).toBe('offline');
    // The fake's close() emits 'close' synchronously when it succeeds — this
    // just proves attach() actually called socket.close() (no throw path here).
  });

  it('attach() after close() swallows a throwing socket.close() (defensive catch)', async () => {
    link = newLink();
    await link.close();
    const fs = fakeSocket();
    fs.closeShouldThrow = true;
    expect(() => link!.attach(fs as unknown as WebSocket, 'd1', EPOCH)).not.toThrow();
  });

  it('closing the previous socket on re-attach swallows a throwing close() (defensive catch)', () => {
    link = newLink();
    const first = fakeSocket();
    first.closeShouldThrow = true;
    link.attach(first as unknown as WebSocket, 'd1', EPOCH);
    const second = fakeSocket();
    expect(() => link!.attach(second as unknown as WebSocket, 'd1', EPOCH)).not.toThrow();
    expect(link.status()).toBe('online');
  });

  it('drops a malformed frame from the host socket instead of throwing', () => {
    link = newLink();
    const fs = fakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });
    expect(() => fs.emit('message', Buffer.from('not a valid wire frame'))).not.toThrow();
    expect(received).toHaveLength(0);
  });

  it('ignores a message arriving on a socket that is no longer the attached one', () => {
    link = newLink();
    const first = fakeSocket();
    link.attach(first as unknown as WebSocket, 'd1', EPOCH);
    const second = fakeSocket();
    link.attach(second as unknown as WebSocket, 'd1', EPOCH); // first is detached now
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });
    // Stale 'message' on the now-detached first socket must be ignored.
    first.emit(
      'message',
      encode({ type: 'host.restarting', hostId: 'd1', reason: 'restart' } satisfies WireEvent),
    );
    expect(received).toHaveLength(0);
  });

  it('accepts a message payload delivered as an array of Buffer fragments', async () => {
    link = newLink();
    const fs = fakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });
    const full = Buffer.from(
      encode({ type: 'host.restarting', hostId: 'd1', reason: 'restart' } satisfies WireEvent),
      'utf8',
    );
    const mid = Math.floor(full.length / 2);
    fs.emit('message', [full.subarray(0, mid), full.subarray(mid)]);
    await waitFor(() => received.length === 1, 1000);
    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe('host.restarting');
  });

  it('logs but does not throw on a socket error event (close follows separately)', () => {
    link = newLink();
    const fs = fakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    expect(() => fs.emit('error', new Error('boom'))).not.toThrow();
    // Link is unaffected until 'close' actually fires.
    expect(link.status()).toBe('online');
  });

  it('lastConnectedAt() is null before any connection, then an epoch-ms after attach', async () => {
    link = newLink();
    expect(link.lastConnectedAt()).toBeNull();
    const { server, client } = await makePair(wss, url);
    sockets.push(client);
    const before = Date.now();
    link.attach(server, 'd1', EPOCH);
    expect(link.lastConnectedAt()).not.toBeNull();
    expect(link.lastConnectedAt()!).toBeGreaterThanOrEqual(before);
  });

  it('injectHostEvent() feeds the same onEvent pipeline a real frame would', () => {
    link = newLink();
    const received: WireEvent[] = [];
    link.onEvent((e) => {
      received.push(e);
    });
    link.injectHostEvent({ type: 'host.online', hostId: 'd1' });
    expect(received).toEqual([{ type: 'host.online', hostId: 'd1' }]);
  });

  it('terminateHostSocket swallows a throwing socket.close() (defensive catch)', () => {
    link = newLink();
    const fs = fakeSocket();
    fs.closeShouldThrow = true;
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    let result = false;
    expect(() => {
      result = link!.terminateHostSocket();
    }).not.toThrow();
    expect(result).toBe(true);
  });

  it('close() swallows a throwing socket.close() (defensive catch) and goes offline', async () => {
    const l = newLink();
    const fs = fakeSocket();
    fs.closeShouldThrow = true;
    l.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    await expect(l.close()).resolves.toBeUndefined();
    expect(l.status()).toBe('offline');
  });

  it('close() with no live socket is a no-op that still marks offline', async () => {
    const l = newLink();
    await expect(l.close()).resolves.toBeUndefined();
    expect(l.status()).toBe('offline');
  });
});

describe('InProcessHostLink', () => {
  it('starts online with a non-null lastConnectedAt', () => {
    const link = new InProcessHostLink();
    expect(link.status()).toBe('online');
    expect(link.lastConnectedAt()).not.toBeNull();
  });

  it('setStatus is a no-op when already at the target status (no duplicate notify)', () => {
    const link = new InProcessHostLink();
    const statuses: string[] = [];
    link.onStatus((s) => statuses.push(s));
    link.setStatus('online'); // already online — no-op, no handler call
    expect(statuses).toEqual([]);
    link.setStatus('offline');
    expect(statuses).toEqual(['offline']);
  });

  it('setStatus back to online refreshes lastConnectedAt', () => {
    const link = new InProcessHostLink();
    link.setStatus('offline');
    const before = Date.now();
    link.setStatus('online');
    expect(link.lastConnectedAt()!).toBeGreaterThanOrEqual(before);
  });

  it('injectHostEvent() drives the same handlers as emit()', () => {
    const link = new InProcessHostLink();
    const received: WireEvent[] = [];
    const unsub = link.onEvent((e) => {
      received.push(e);
    });
    link.injectHostEvent({ type: 'host.online', hostId: 'd1' });
    expect(received).toEqual([{ type: 'host.online', hostId: 'd1' }]);
    unsub();
    link.injectHostEvent({ type: 'host.online', hostId: 'd1' });
    expect(received).toHaveLength(1); // unsubscribed — no further delivery
  });

  it('onStatus unsubscribe stops further delivery', () => {
    const link = new InProcessHostLink();
    const statuses: string[] = [];
    const unsub = link.onStatus((s) => statuses.push(s));
    link.setStatus('offline');
    unsub();
    link.setStatus('online');
    expect(statuses).toEqual(['offline']);
  });

  it('close() resolves with nothing to tear down', async () => {
    const link = new InProcessHostLink();
    await expect(link.close()).resolves.toBeUndefined();
  });

  it('send() records the surface + event for test introspection', () => {
    const link = new InProcessHostLink();
    link.send('srf-1', { type: 'host.online', hostId: 'd1' });
    expect(link.sent).toEqual([
      { surfaceId: 'srf-1', event: { type: 'host.online', hostId: 'd1' } },
    ]);
  });
});

async function waitFor(pred: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor: timed out');
}
