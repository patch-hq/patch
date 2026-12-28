// What the account socket takes a hello's word for (spec/10 § Surface linking,
// § Renewal): never another device's id, never a credential past its expiry,
// never a token made for hardware that has its own socket.

import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential, type SurfaceKind } from '@patch/auth';
import { encode, WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { PresenceTracker } from '../src/presence.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { connectSocket, newHub } from './helpers/new-hub.js';

const NOW = 1_800_000_000;

class FakeSocket extends EventEmitter {
  sent: { type: string; reason?: string }[] = [];
  closed: { code?: number; reason?: string }[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as { type: string; reason?: string });
  }
  ping(): void {
    this.emit('pong');
  }
  close(code?: number, reason?: string): void {
    this.closed.push({ code, reason });
    this.emit('close', code, Buffer.from(reason ?? ''));
  }
  types(): string[] {
    return this.sent.map((f) => f.type);
  }
}

describe('what a hello is trusted for', () => {
  let dir: string;
  let clock: number;
  let sockets: FakeSocket[];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-hello-trust-'));
    clock = NOW;
    sockets = [];
  });
  afterEach(() => {
    for (const s of sockets) if (s.closed.length === 0) s.close(1000, 'test over');
    rmSync(dir, { recursive: true, force: true });
  });

  function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(58));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const hub = newHub({
      logger: pino({ level: 'silent' }),
      registry,
      presence: new PresenceTracker(),
      hostLink: new InProcessHostLink(),
      idGenerator: () => 'id-1',
      nowSec: () => clock,
      surfaceKeepalive: { pingIntervalMs: 10, silenceTimeoutMs: 60_000 },
    });
    const hello = async (
      surfaceId: string,
      surfaceKind: SurfaceKind,
      deviceId: string,
    ): Promise<FakeSocket> => {
      const auth = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId,
        surfaceKind,
        label: surfaceId,
        now: NOW,
        expiresAt: NOW + 3600,
      });
      const socket = new FakeSocket();
      sockets.push(socket);
      connectSocket(hub, socket as unknown as WebSocket, surfaceId);
      socket.emit(
        'message',
        Buffer.from(
          encode({
            type: 'hello',
            protocol: WIRE_PROTOCOL_VERSION,
            clientType: 'surface-mobile',
            clientVersion: '0.0.0-test',
            deviceId,
            deviceName: surfaceId,
            auth,
          } satisfies WireEvent),
        ),
      );
      await vi.waitFor(() => expect(socket.sent.length + socket.closed.length).toBeGreaterThan(0));
      return socket;
    };
    return { registry, hub, hello };
  }

  it('claiming another device’s id does not sign that device out', async () => {
    const { registry, hello } = setup();
    registry.upsertSurface({
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: NOW - 100,
      deviceId: 'android-1',
    });
    registry.upsertSurface({
      surfaceId: 'calls-only',
      surfaceKind: 'voice-app',
      label: 'calls-only',
      issuedAt: NOW,
      deviceId: 'voice:android-1',
    });
    const phone = await hello('phone', 'mobile', 'android-1');
    // Twice: the first claim must not become the proof for the second.
    for (let i = 0; i < 2; i++) {
      const attacker = await hello('calls-only', 'voice-app', 'android-1');
      expect(attacker.types()).toContain('auth.ok');
    }
    expect(registry.isSurfaceRevoked('phone')).toBe(false);
    expect(phone.closed).toEqual([]);
    expect(registry.getSurface('calls-only')?.deviceId).toBe('voice:android-1');
  });

  it('an open socket closes when its credential runs out', async () => {
    const { registry, hub, hello } = setup();
    registry.upsertSurface({
      surfaceId: 'phone',
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: NOW,
    });
    const phone = await hello('phone', 'mobile', 'android-1');
    await new Promise((r) => setTimeout(r, 50));
    expect(phone.closed).toEqual([]);
    clock = NOW + 3600;
    await vi.waitFor(() =>
      expect(phone.closed).toEqual([{ code: 4401, reason: 'credential expired' }]),
    );
    expect(phone.types()).toContain('auth.expired');
    expect(phone.types()).not.toContain('auth.revoked');
    expect(hub.connectedSurfaceIds()).toEqual([]);
  });

  it.each(['tv', 'voice-device'] as const)(
    'a %s token is refused even when it carries an expiry',
    async (kind) => {
      const { registry, hub, hello } = setup();
      registry.upsertSurface({
        surfaceId: 'hardware',
        surfaceKind: kind,
        label: 'hardware',
        issuedAt: NOW,
      });
      const socket = await hello('hardware', kind, 'hardware-1');
      expect(socket.types()).not.toContain('auth.ok');
      expect(socket.closed).toEqual([{ code: 4401, reason: 'invalid credential' }]);
      expect(hub.connectedSurfaceIds()).toEqual([]);
    },
  );
});
