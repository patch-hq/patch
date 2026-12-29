// What a socket may send before and after it is known who is on it
// (src/edge/frames.ts, src/edge/limits.ts), against the installed `ws`: the
// per-socket limit rests on its internals, and these fail if it stops honouring them.

import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createServer } from '../src/http/create-server.js';
import {
  allowFrames,
  CLOSE_FRAME_TOO_BIG,
  FRAME_BYTES,
  RELAY_DEVICE_HEADER,
  RELAY_MARKER,
  SOCKETS_PER_ADDRESS,
} from '../src/edge/index.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A server whose socket signs in as a host on its first message, then reports each message's size. */
async function listen(): Promise<string> {
  ({ app } = await createServer({ logger: false }));
  app.get('/ws', { websocket: true }, (socket) => {
    socket.once('message', () => {
      allowFrames(socket, 'host');
      socket.on('message', (data: Buffer) => socket.send(String(data.length)));
      socket.send('signed-in');
    });
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}

const opened = (ws: WebSocket): Promise<void> =>
  new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
const closed = (ws: WebSocket): Promise<{ code: number; reason: string }> =>
  new Promise((resolve) =>
    ws.once('close', (code, reason) => resolve({ code, reason: `${reason}` })),
  );
const nextMessage = (ws: WebSocket): Promise<string> =>
  new Promise((resolve) => ws.once('message', (data) => resolve(String(data))));

describe('frame size by caller', () => {
  for (const perMessageDeflate of [false, true]) {
    it(`closes a socket that sends an oversized frame before signing in, saying why (deflate ${perMessageDeflate})`, async () => {
      const ws = new WebSocket(await listen(), { perMessageDeflate });
      await opened(ws);
      const end = closed(ws);
      // Compresses to almost nothing: the limit is on what it inflates to.
      ws.send('a'.repeat(FRAME_BYTES.preSignIn + 1));
      expect(await end).toEqual({
        code: CLOSE_FRAME_TOO_BIG,
        reason: `message over the ${FRAME_BYTES.preSignIn} bytes allowed before sign-in`,
      });
    });

    it(`takes a signed-in host's largest frame, and closes on one past it (deflate ${perMessageDeflate})`, async () => {
      const ws = new WebSocket(await listen(), { perMessageDeflate });
      await opened(ws);
      ws.send('hello');
      expect(await nextMessage(ws)).toBe('signed-in');
      // A raw artifact: base64 of a 50 MB file.
      const artifact = Buffer.alloc(70 * 1024 * 1024, 'a');
      ws.send(artifact);
      expect(await nextMessage(ws)).toBe(String(artifact.length));
      const end = closed(ws);
      ws.send(Buffer.alloc(FRAME_BYTES.host + 1, 'a'));
      expect(await end).toEqual({
        code: CLOSE_FRAME_TOO_BIG,
        reason: `message over the ${FRAME_BYTES.host} bytes allowed from a host`,
      });
    }, 60_000);
  }
});

describe('sockets per address', () => {
  it('refuses one past the cap with a reason, and takes another once one closes', async () => {
    const url = await listen();
    const held: WebSocket[] = [];
    for (let i = 0; i < SOCKETS_PER_ADDRESS; i++) {
      const ws = new WebSocket(url);
      await opened(ws);
      held.push(ws);
    }
    const over = new WebSocket(url);
    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      over.once('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      over.once('open', () => reject(new Error('the socket past the cap was accepted')));
    });
    expect(response.status).toBe(429);
    expect(JSON.parse(response.body)).toEqual({
      error: `too many connections: 127.0.0.1 already holds ${SOCKETS_PER_ADDRESS} open sockets`,
    });

    const first = held[0] as WebSocket;
    const gone = closed(first);
    first.close();
    await gone;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const again = new WebSocket(url);
    await opened(again);
    for (const ws of [...held, again]) ws.terminate();
  }, 30_000);

  it('one relayed device at the cap leaves another its own', async () => {
    const url = await listen();
    const held: WebSocket[] = [];
    const dial = (device: string): Promise<number> =>
      new Promise((resolve) => {
        const ws = new WebSocket(url, {
          headers: { [RELAY_MARKER.name]: RELAY_MARKER.value, [RELAY_DEVICE_HEADER]: device },
        });
        held.push(ws);
        ws.on('error', () => undefined); // terminated below, or refused
        ws.once('open', () => resolve(101));
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      });
    for (let i = 0; i < SOCKETS_PER_ADDRESS; i++) expect(await dial('a')).toBe(101);
    expect(await dial('a')).toBe(429);
    expect(await dial('b')).toBe(101);
    for (const ws of held) ws.terminate();
  }, 30_000);
});
