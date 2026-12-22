// A host's frames are taken one after another per link. When a newer link takes the host over, what is
// still queued on the old one is older than what the new one says and must not be applied after it.

import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { encode, type WireEvent } from '@patch/wire';
import type WebSocket from 'ws';
import { bindHostSocket, type HostSocketContext } from '../src/host-socket.js';

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  ping = vi.fn();
  send = vi.fn();
  close = vi.fn();
  terminate = vi.fn();
}

// The frame's `hostId` is its label: a host.online frame carries nothing else.
const frame = (_host: string, tag: string): Buffer =>
  Buffer.from(encode({ type: 'host.online', hostId: tag }));

describe('frames queued on a replaced host link', () => {
  it('are dropped, while the link that replaced it is heard', async () => {
    const link: HostSocketContext['link'] = { socket: null };
    const seen: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const ctx = {
      opts: {
        logger: pino({ level: 'silent' }),
        keepalive: { pingIntervalMs: 60_000, pongTimeoutMs: 600_000 },
      },
      link,
      deadLetterFailures: new Map(),
      deliverInbox: () => undefined,
      handleHostFrame: async (event: WireEvent) => {
        const tag = (event as unknown as { hostId: string }).hostId;
        if (tag === 'old-first') await slow;
        seen.push(tag);
        return { why: null, done: null };
      },
      inject: () => undefined,
      setStatus: () => undefined,
    } as unknown as HostSocketContext;

    const oldSocket = new FakeSocket();
    link.socket = oldSocket as unknown as WebSocket;
    bindHostSocket(ctx, oldSocket as unknown as WebSocket, 'h');
    oldSocket.emit('message', frame('h', 'old-first'));
    oldSocket.emit('message', frame('h', 'old-description'));
    await new Promise((r) => setTimeout(r, 5));

    const newSocket = new FakeSocket();
    link.socket = newSocket as unknown as WebSocket;
    bindHostSocket(ctx, newSocket as unknown as WebSocket, 'h');
    newSocket.emit('message', frame('h', 'new-description'));
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual(['new-description']);

    release();
    await new Promise((r) => setTimeout(r, 20));
    // The frame already being handled finishes; the one behind it, from the replaced link, is not applied.
    expect(seen).toEqual(['new-description', 'old-first']);
  });

  it('are still applied when the link only closed and nothing replaced it', async () => {
    const link: HostSocketContext['link'] = { socket: null };
    const seen: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const ctx = {
      opts: {
        logger: pino({ level: 'silent' }),
        keepalive: { pingIntervalMs: 60_000, pongTimeoutMs: 600_000 },
      },
      link,
      deadLetterFailures: new Map(),
      deliverInbox: () => undefined,
      handleHostFrame: async (event: WireEvent) => {
        const tag = (event as unknown as { hostId: string }).hostId;
        if (tag === 'first') await slow;
        seen.push(tag);
        return { why: null, done: null };
      },
      inject: () => undefined,
      setStatus: () => undefined,
    } as unknown as HostSocketContext;

    const socket = new FakeSocket();
    link.socket = socket as unknown as WebSocket;
    bindHostSocket(ctx, socket as unknown as WebSocket, 'h');
    socket.emit('message', frame('h', 'first'));
    socket.emit('message', frame('h', 'restarting'));
    socket.emit('close', 1005, Buffer.alloc(0));
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual(['first', 'restarting']);
  });
});
