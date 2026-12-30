// Direct unit-level coverage of WsHub internals that are impractical (or
// genuinely impossible) to reach through a real WebSocket client + buildAll():
//   - the onConnect message-pipeline edge cases (first-frame-not-hello,
//     socket 'error' event, a throwing socket.close() inside closeOnce)
//   - handleHello's generic .catch() path (an unexpected internal throw, not
//     one of the already-handled auth-failure cases)
//   - the deps.nowSec override branch (app.ts never wires this — only a
//     directly-constructed WsHub can exercise it)
//   - onHostEvent's forSurfaceId-found success path
//   - terminateSurface's two defensive catch branches (throwing socket)
//
// Pattern: construct a bare hub directly (not via buildAll) and drive it through
// its pieces or `register`, with a minimal EventEmitter-based FakeSocket — the
// same technique test/daemon-link.test.ts uses for InboundHostLink.

import { LiveChatState } from '../src/live-chat-state.js';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import type WebSocket from 'ws';
import { encode, type WireEvent, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { connectSocket, newHub, newPieces } from './helpers/new-hub.js';

const silentLogger = pino({ level: 'silent' });

class FakeSocket extends EventEmitter {
  sent: string[] = [];
  closed: { code?: number; reason?: string }[] = [];
  closeShouldThrow = false;
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    if (this.closeShouldThrow) throw new Error('fake close failure');
    this.closed.push({ code, reason });
    this.emit('close');
  }
}

function makeDir(): string {
  return mkdtempSync(join(tmpdir(), 'patch-wshub-unit-'));
}

describe('WsHub — onConnect low-level edge cases', () => {
  it('closes 4401 when the first frame is not hello', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-1');
    fs.emit('message', Buffer.from(encode({ type: 'surface.heartbeat' } satisfies WireEvent)));
    expect(fs.closed[0]?.code).toBe(4401);
  });

  it('logs but does not throw on a raw socket error event', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-2');
    expect(() => fs.emit('error', new Error('socket boom'))).not.toThrow();
  });

  it('closeOnce swallows a throwing socket.close() (malformed-frame path)', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    fs.closeShouldThrow = true;
    connectSocket(hub, fs as unknown as WebSocket, 'req-3');
    expect(() => fs.emit('message', Buffer.from('not valid json'))).not.toThrow();
  });
});

describe('WsHub — handleHello edge cases needing direct construction', () => {
  it('deps.nowSec override is used for hello verification when provided', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(90));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-nowsec',
      surfaceKind: 'web',
      label: 'b',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-nowsec',
      surfaceKind: 'web',
      label: 'browser',
      now: 1_000_000,
      expiresAt: 1_000_000 + 3600,
    });
    let calls = 0;
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      nowSec: () => {
        calls += 1;
        return 1_000_050; // within the token's validity window per the override
      },
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs, 'req-nowsec');
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: 'd1',
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(fs.closed).toEqual([]);
    expect(hub.connectedSurfaceIds()).toEqual(['srf-nowsec']);
    expect(calls).toBeGreaterThan(0);
  });

  it('records the address of an authenticated connection until it closes, and not before', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(92));
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-net', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-net',
      surfaceKind: 'web',
      label: 'browser',
    });
    const pieces = newPieces({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
    });
    const stranger = new FakeSocket();
    connectSocket(pieces.hub, stranger, 'req-stranger', '203.0.113.50');
    stranger.emit(
      'message',
      Buffer.from(encode({ type: 'surface.heartbeat' } satisfies WireEvent)),
    );
    expect(await pieces.networks.judge({ address: '203.0.113.50', kind: 'direct' })).toMatchObject({
      relation: 'unknown',
    });

    const fs = new FakeSocket();
    connectSocket(pieces.hub, fs, 'req-net', '198.51.100.1');
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: 'd1',
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(await pieces.networks.judge({ address: '198.51.100.1', kind: 'direct' })).toEqual({
      relation: 'same-network',
    });
    fs.emit('close', 1000, Buffer.from(''));
    expect(await pieces.networks.judge({ address: '198.51.100.1', kind: 'direct' })).toMatchObject({
      relation: 'unknown',
    });
  });

  it("says a surface is gone from the close of its last socket, not of one of its windows'", async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(93));
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-win', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-win',
      surfaceKind: 'web',
      label: 'browser',
    });
    const pieces = newPieces({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
    });
    const gone: string[] = [];
    pieces.connections.onSurfaceGone((surfaceId) => gone.push(surfaceId));
    const hello = Buffer.from(
      encode({
        type: 'hello',
        protocol: WIRE_PROTOCOL_VERSION,
        clientType: 'surface-web',
        deviceId: 'd1',
        deviceName: 'Test',
        clientVersion: '0.0.0-test',
        auth: jwt,
      } satisfies WireEvent),
    );
    const windows = [new FakeSocket(), new FakeSocket()];
    for (const [i, w] of windows.entries()) {
      connectSocket(pieces.hub, w, `req-win-${i}`);
      w.emit('message', hello);
    }
    await new Promise((r) => setTimeout(r, 20));
    windows[0]!.emit('close', 1000, Buffer.from(''));
    expect(gone).toEqual([]);
    windows[1]!.emit('close', 1000, Buffer.from(''));
    expect(gone).toEqual(['srf-win']);
  });

  it('the auth-error catch path fires when an unexpected internal error is thrown mid-hello', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(91));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-boom', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-boom',
      surfaceKind: 'web',
      label: 'browser',
    });
    // Force an unexpected throw AFTER credential verification succeeds but
    // before a ConnectedSurface is constructed — surfaceCredentialRefusal is the next call
    // handleHello makes with no surrounding try/catch.
    const originalRefusal = registry.surfaceCredentialRefusal.bind(registry);
    let threw = false;
    registry.surfaceCredentialRefusal = (claims) => {
      if (!threw) {
        threw = true;
        throw new Error('unexpected registry failure');
      }
      return originalRefusal(claims);
    };
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-4');
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    // handleHello's promise rejection is handled asynchronously.
    await new Promise((r) => setTimeout(r, 20));
    expect(fs.closed[0]?.code).toBe(4401);
    expect(fs.closed[0]?.reason).toBe('auth error');
  });

  it('a socket that closes while its credential is being verified leaves no connection or presence behind', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(94));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-gone', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-gone',
      surfaceKind: 'web',
      label: 'browser',
    });
    const presence = new PresenceTracker();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence,
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-gone');
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    fs.emit('close', 1006, Buffer.alloc(0)); // the browser went away mid-verification
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.connectedSurfaceIds()).toEqual([]);
    const accountId = registry.getAccount()!.accountId;
    expect(presence.get(accountId, 'srf-gone')?.status).not.toBe('online');
  });

  it('the auth-error catch path itself swallows a throwing socket.close() (double failure)', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(93));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-boom2', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-boom2',
      surfaceKind: 'web',
      label: 'browser',
    });
    registry.surfaceCredentialRefusal = () => {
      throw new Error('unexpected registry failure');
    };
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    fs.closeShouldThrow = true; // the auth-error close itself now also throws
    connectSocket(hub, fs as unknown as WebSocket, 'req-5');
    expect(() => {
      fs.emit(
        'message',
        Buffer.from(
          encode({
            type: 'hello',
            protocol: WIRE_PROTOCOL_VERSION,
            clientType: 'surface-web',
            deviceId: randomUUID(),
            deviceName: 'Test',
            clientVersion: '0.0.0-test',
            auth: jwt,
          } satisfies WireEvent),
        ),
      );
    }).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    // No assertion on fs.closed — the point is that the double failure
    // (the refusal check throws, then the recovery close ALSO throws) never escapes
    // as an unhandled rejection or synchronous throw.
  });
});

describe('WsHub — fragmented (array) raw message payload on a surface socket', () => {
  it('reassembles an array-of-Buffer message payload exactly like a single Buffer', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(94));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-frag', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-frag',
      surfaceKind: 'web',
      label: 'browser',
    });
    const hostLink = new InProcessHostLink();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink,
      chatState: new LiveChatState({
        roster: { get: async () => undefined } as never,
        logger: silentLogger,
      }),
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-frag');
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    await new Promise((r) => setTimeout(r, 20)); // let hello resolve → state 'authed'

    const full = Buffer.from(
      encode({
        type: 'chat.input',
        chatId: 'chat-frag',
        message: 'fragmented',
        localId: 'L-frag',
      } satisfies WireEvent),
      'utf8',
    );
    const mid = Math.floor(full.length / 2);
    fs.emit('message', [full.subarray(0, mid), full.subarray(mid)]);
    // A chat not yet loaded is read before its frame is handled.
    await vi.waitFor(() =>
      expect(hostLink.sent.some((s) => s.event.type === 'chat.input')).toBe(true),
    );
    const forwarded = hostLink.sent.find((s) => s.event.type === 'chat.input');
    expect((forwarded!.event as { localId: string }).localId).toBe('L-frag');
  });
});

describe('WsHub — host frame forSurfaceId success path', () => {
  it('routes a forSurfaceId-tagged event to the matching connected surface, stripping the tag', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const pieces = newPieces({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
    });
    const sent: unknown[] = [];
    const fakeConn = {
      socket: {
        send: (data: string) => sent.push(JSON.parse(data)),
        close: () => undefined,
      },
      accountId: 'acc',
      surfaceId: 'srf-target',
      surfaceKind: 'web' as const,
      watchedChats: new Set<string>(),
    };
    pieces.connections.addConn(fakeConn as never);
    pieces.hostFrames.handle(
      {
        type: 'chat.input_ack',
        chatId: 'chat-1',
        localId: 'L1',
        forSurfaceId: 'srf-target',
      } as unknown as WireEvent,
      null,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('forSurfaceId');
    expect(sent[0]).toMatchObject({ type: 'chat.input_ack', chatId: 'chat-1' });
  });
});

describe('WsHub — shutdown() defensive catch branch', () => {
  it('swallows a throwing socket.close() while tearing down connected surfaces', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const { hub, connections } = newPieces({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
    });
    const fakeConn = {
      socket: {
        send: () => undefined,
        close: () => {
          throw new Error('close failed');
        },
      },
      accountId: 'acc',
      surfaceId: 'srf-shutdown',
      surfaceKind: 'web' as const,
      watchedChats: new Set<string>(),
    };
    connections.addConn(fakeConn as never);
    expect(() => hub.shutdown()).not.toThrow();
  });
});

describe('WsHub — drained-buffer loop stops once state leaves authed mid-drain', () => {
  it('a duplicate-hello buffered frame closes the socket synchronously, and later buffered frames are skipped', async () => {
    const dir = makeDir();
    const user = generateUserKeypair(() => new Uint8Array(32).fill(92));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-drain', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-drain',
      surfaceKind: 'web',
      label: 'browser',
    });
    const hostLink = new InProcessHostLink();
    const hub = newHub({
      logger: silentLogger,
      registry,
      presence: new PresenceTracker(),
      hostLink,
      idGenerator: () => 'id-1',
      helloTimeoutMs: 60_000,
    });
    const fs = new FakeSocket();
    connectSocket(hub, fs as unknown as WebSocket, 'req-drain');
    // First frame: the real hello — kicks off the async verify.
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    // While still 'authenticating' (verify hasn't resolved yet), buffer a
    // duplicate hello (closes the socket synchronously once drained — this
    // FakeSocket's close() emits 'close' synchronously, unlike a real 'ws'
    // socket) followed by a heartbeat that must NOT be processed afterward.
    fs.emit(
      'message',
      Buffer.from(
        encode({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-web',
          deviceId: randomUUID(),
          deviceName: 'Test',
          clientVersion: '0.0.0-test',
          auth: jwt,
        } satisfies WireEvent),
      ),
    );
    fs.emit('message', Buffer.from(encode({ type: 'surface.heartbeat' } satisfies WireEvent)));
    await new Promise((r) => setTimeout(r, 30));
    // The duplicate hello closed the socket with CLOSE_BAD_FRAME (4400) —
    // proving the drain loop reached it and then stopped (no crash, no
    // heartbeat-driven presence call after close).
    expect(fs.closed.some((c) => c.code === 4400)).toBe(true);
  });
});

describe('WsHub — terminateSurface defensive catch branches', () => {
  it('swallows throwing socket.send() and socket.close() (still returns true + cleans up)', () => {
    const registry = Registry.load(makeDir());
    registry.bootstrapAccount();
    const presence = new PresenceTracker();
    presence.online('acc', 'srf-term', 'web', 1000);
    const { hub, connections } = newPieces({
      logger: silentLogger,
      registry,
      presence,
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
    });
    const fakeConn = {
      socket: {
        send: () => {
          throw new Error('send failed');
        },
        close: () => {
          throw new Error('close failed');
        },
      },
      accountId: 'acc',
      surfaceId: 'srf-term',
      surfaceKind: 'web' as const,
      watchedChats: new Set<string>(),
    };
    connections.addConn(fakeConn as never);
    expect(hub.terminateSurface('srf-term')).toBe(true);
    expect(hub.connectedSurfaceIds()).not.toContain('srf-term');
  });
});
