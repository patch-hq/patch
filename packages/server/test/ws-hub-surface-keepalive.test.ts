// A surface whose connection dies without a close (a phone that left the
// network, a laptop that slept) is noticed by the server: it is pinged, and a
// socket that stops answering is dropped. Left open, it held every frame sent
// to it in memory, and the surface read as connected, for as long as the TCP
// connection took to die, which behind a proxy is never.

import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const SURFACE = 'srf-phone-keepalive';

describe('WS hub: a surface that stops answering', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-wshub-keepalive-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(77));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: SURFACE,
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: SURFACE,
      surfaceKind: 'mobile',
      label: 'phone',
    });
    const built = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
      surfaceKeepalive: { pingIntervalMs: 20, silenceTimeoutMs: 150 },
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = built.app.server.address() as AddressInfo;
    const connect = async (autoPong: boolean): Promise<WebSocket> => {
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`, { autoPong });
      await new Promise((r) => ws.once('open', r));
      const authed = new Promise<void>((resolve) =>
        ws.on('message', (raw) => {
          if (JSON.parse(String(raw)).type === 'auth.ok') resolve();
        }),
      );
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: WIRE_PROTOCOL_VERSION,
          clientType: 'surface-cli',
          clientVersion: '0.0.0-test',
          auth: jwt,
          deviceId: randomUUID(),
          deviceName: 'Test phone',
        }),
      );
      await authed;
      return ws;
    };
    return { built, connect };
  }

  it('drops a socket that stops answering pings', async () => {
    const { built, connect } = await setup();
    try {
      const ws = await connect(false);
      expect(built.wsHub.connectedSurfaceIds()).toEqual([SURFACE]);
      const closed = new Promise((r) => ws.once('close', r));
      await closed;
      await vi.waitFor(() => expect(built.wsHub.connectedSurfaceIds()).toEqual([]));
    } finally {
      await built.app.close();
    }
  });

  it('keeps a socket that answers, though it sends nothing else', async () => {
    const { built, connect } = await setup();
    try {
      const ws = await connect(true);
      await new Promise((r) => setTimeout(r, 400));
      expect(ws.readyState).toBe(WebSocket.OPEN);
      expect(built.wsHub.connectedSurfaceIds()).toEqual([SURFACE]);
      ws.close();
    } finally {
      await built.app.close();
    }
  });
});
