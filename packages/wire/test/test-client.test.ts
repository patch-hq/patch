// WireTestClient unit tests using a vanilla `ws` server fixture (no Fastify
// dependency from @patch/wire — it would create a circular dep). The fixture
// just speaks the wire protocol over a raw WS, which is exactly the contract.

import { describe, test, expect } from 'vitest';
import net from 'node:net';
import { WebSocketServer, type WebSocket as WSConn } from 'ws';
import { WireTestClient } from '../src/test-client.js';
import { decode, encode, type WireEvent } from '../src/index.js';

interface Fixture {
  url: string;
  received: WireEvent[];
  // Fires whenever the server gets a frame.
  onMessage: ((event: WireEvent, conn: WSConn) => void) | null;
  close: () => Promise<void>;
}

async function startFixture(): Promise<Fixture> {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
  const addr = wss.address();
  if (typeof addr !== 'object' || addr === null) throw new Error('no address');
  const url = `ws://127.0.0.1:${addr.port}`;
  const fixture: Fixture = {
    url,
    received: [],
    onMessage: null,
    close: () =>
      new Promise<void>((resolve) => {
        wss.close(() => resolve());
        for (const c of wss.clients) c.terminate();
      }),
  };
  wss.on('connection', (conn) => {
    conn.on('message', (raw) => {
      const event = decode(raw as Buffer);
      fixture.received.push(event);
      fixture.onMessage?.(event, conn);
    });
  });
  return fixture;
}

async function waitFor(pred: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('WireTestClient', () => {
  test('sends hello on connect', async () => {
    const fx = await startFixture();
    try {
      const client = new WireTestClient({
        url: fx.url,
        clientType: 'surface-web',
        clientVersion: '0.1.0',
        auth: 'tok',
      });
      await client.connect();
      await waitFor(() => fx.received.length >= 1, 1000);
      expect(fx.received.length).toBe(1);
      const hello = fx.received[0];
      expect(hello?.type).toBe('hello');
      if (hello?.type === 'hello') {
        expect(hello.clientType).toBe('surface-web');
        expect(hello.clientVersion).toBe('0.1.0');
        expect(hello.auth).toBe('tok');
      }
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test('on receives typed events from the server', async () => {
    const fx = await startFixture();
    try {
      fx.onMessage = (_event, conn) => {
        const msg: WireEvent = {
          type: 'chat.message',
          chatId: 'c1',
          role: 'assistant',
          content: 'hi from server',
          seq: 5,
        };
        conn.send(encode(msg));
      };
      const client = new WireTestClient({ url: fx.url });
      await client.connect();
      const received = await client.waitFor('chat.message');
      expect(received.chatId).toBe('c1');
      expect(received.seq).toBe(5);
      expect(client.lastSeq('c1')).toBe(5);
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test('sendInput emits chat.input with explicit localId', async () => {
    const fx = await startFixture();
    try {
      const client = new WireTestClient({ url: fx.url });
      await client.connect();
      client.sendInput({ chatId: 'c1', message: 'hello', localId: 'lid-7' });
      await waitFor(() => fx.received.length >= 2, 1000);
      const input = fx.received[1];
      expect(input?.type).toBe('chat.input');
      if (input?.type === 'chat.input') {
        expect(input.chatId).toBe('c1');
        expect(input.message).toBe('hello');
        expect(input.localId).toBe('lid-7');
      }
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test("a history page's entries reach handlers as frames and count toward lastSeq", async () => {
    const fx = await startFixture();
    try {
      fx.onMessage = (event, conn) => {
        if (event.type !== 'hello') return;
        conn.send(
          encode({
            type: 'chat.history',
            requestId: 'r',
            chatId: 'c1',
            entries: [
              { type: 'chat.message', chatId: 'c1', role: 'assistant', content: 'a', seq: 6 },
              { type: 'chat.message', chatId: 'c1', role: 'assistant', content: 'b', seq: 7 },
            ],
            more: false,
            through: 7,
            pending: [],
            queued: [],
          }),
        );
      };
      const client = new WireTestClient({ url: fx.url });
      const seen: number[] = [];
      client.on('chat.message', (e) => seen.push(e.seq));
      await client.connect();
      await waitFor(() => seen.length === 2, 1000);
      expect(seen).toEqual([6, 7]);
      expect(client.lastSeq('c1')).toBe(7);
      client.historyFromLastSeen('c1');
      await waitFor(() => fx.received.length >= 2, 1000);
      expect(fx.received[1]).toMatchObject({ type: 'chat.history_request', after: 7 });
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test('buffers seq monotonically per chat; lastSeq is undefined for unseen chats', async () => {
    const fx = await startFixture();
    try {
      fx.onMessage = (event, conn) => {
        if (event.type !== 'hello') return;
        for (const seq of [0, 1, 2, 5]) {
          conn.send(
            encode({
              type: 'chat.message',
              chatId: 'c1',
              role: 'assistant',
              content: `m${seq}`,
              seq,
            }),
          );
        }
      };
      const client = new WireTestClient({ url: fx.url });
      await client.connect();
      await client.waitFor('chat.message', (e) => e.seq === 5);
      expect(client.lastSeq('c1')).toBe(5);
      expect(client.lastSeq('other')).toBeUndefined();
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test('connect rejects on connection error (nothing listening)', async () => {
    // Bind a server just to learn a free port, then close it immediately so
    // nothing is listening there — the ws client should emit a real 'error'
    // (ECONNREFUSED) and connect() should reject with it.
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, resolve));
    const addr = probe.address();
    if (typeof addr !== 'object' || addr === null) throw new Error('no address');
    const port = addr.port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const client = new WireTestClient({ url: `ws://127.0.0.1:${port}`, connectTimeoutMs: 2000 });
    await expect(client.connect()).rejects.toThrow();
  });

  test('connect rejects with a timeout error when the handshake never completes', async () => {
    // A raw TCP server that accepts the connection but never speaks HTTP/WS —
    // the ws client hangs in CONNECTING until our short timeout fires.
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      // Accept and do nothing; never upgrade.
      sockets.add(socket);
      socket.on('error', () => {
        /* ignore ECONNRESET from the client-side terminate() on timeout */
      });
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (typeof addr !== 'object' || addr === null) throw new Error('no address');
    const port = addr.port;
    try {
      const client = new WireTestClient({ url: `ws://127.0.0.1:${port}`, connectTimeoutMs: 50 });
      await expect(client.connect()).rejects.toThrow(/connect timeout after 50ms/);
    } finally {
      // The accepted socket never had a reader attached (we never spoke
      // HTTP), so it stays paused and its 'end' never fires on its own —
      // destroy it explicitly or server.close()'s callback would hang
      // waiting for a connection that will never fully close itself.
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('waitFor rejects with a timeout error when the event never arrives', async () => {
    const fx = await startFixture();
    try {
      const client = new WireTestClient({ url: fx.url });
      await client.connect();
      await expect(client.waitFor('chat.message', undefined, 20)).rejects.toThrow(
        /WireTestClient.waitFor\(chat.message\): timed out after 20ms/,
      );
      await client.close();
    } finally {
      await fx.close();
    }
  });

  test('send throws when not connected', () => {
    const client = new WireTestClient({ url: 'ws://127.0.0.1:1' });
    expect(() => client.send({ type: 'surface.heartbeat' })).toThrow(
      'WireTestClient: not connected',
    );
  });

  test('connect throws if called twice on the same client', async () => {
    const fx = await startFixture();
    try {
      const client = new WireTestClient({ url: fx.url });
      await client.connect();
      await expect(client.connect()).rejects.toThrow('WireTestClient already connected');
      await client.close();
    } finally {
      await fx.close();
    }
  });
});

// A `patch` CLI build is a reader that routinely LAGS the server it talks to —
// the server is deployed on its own schedule and the CLI is whatever is
// installed on that host. spec/03 § Forward compatibility says such a reader
// decodes with `decodeCompat`; this client decoded strictly, inside a `ws`
// 'message' handler with no try/catch, so one added field on `chat.state`
// turned every `patch logs` / TUI session into an uncaught exception.
describe('a client that may be older than its server', () => {
  test('compat mode survives an unknown field and still delivers the event', async () => {
    const fixture = await startFixture();
    const client = new WireTestClient({ url: fixture.url, compat: true });
    const seen: WireEvent[] = [];
    const errors: Error[] = [];
    client.onError((e) => errors.push(e));
    client.on('chat.state', (e) => seen.push(e));
    try {
      fixture.onMessage = (event, conn) => {
        if (event.type !== 'hello') return;
        // What a NEWER server sends: a known event carrying a field this build
        // has never heard of.
        conn.send(
          JSON.stringify({
            type: 'chat.state',
            chatId: 'c1',
            activity: 'idle',
            permissionMode: 'default',
            lastUpdated: 1700000000,
            somethingNewer: { resetsAt: 1 },
          }),
        );
      };
      await client.connect();
      await waitFor(() => seen.length > 0, 3000);
      expect(seen[0]?.type).toBe('chat.state');
      expect(errors).toEqual([]);
    } finally {
      await client.close();
      await fixture.close();
    }
  });

  test('the DEFAULT stays strict, so tests still catch schema drift', async () => {
    const fixture = await startFixture();
    const client = new WireTestClient({ url: fixture.url });
    const errors: Error[] = [];
    client.onError((e) => errors.push(e));
    try {
      fixture.onMessage = (event, conn) => {
        if (event.type !== 'hello') return;
        conn.send(
          JSON.stringify({
            type: 'chat.state',
            chatId: 'c1',
            activity: 'idle',
            permissionMode: 'default',
            lastUpdated: 1700000000,
            nope: 1,
          }),
        );
      };
      await client.connect();
      await waitFor(() => errors.length > 0, 3000);
      expect(errors[0]?.message).toMatch(/schema validation failed/);
    } finally {
      await client.close();
      await fixture.close();
    }
  });
});
