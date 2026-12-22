// A machine joining a server that has no address of its own (spec/10 § Relay,
// § Host registration): the installer's requests and the host's own, through a
// real relay and the real encrypted session, to a stand-in for the server.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { channelFor, generateServerIdentity, toBase64Url } from '@patch/relay';
import { RelayHost } from '@patch/relay/host';
import { createRelayServer, type RelayServerHandle } from '@patch/relay/server';
import { relayFetch } from '../src/installer/join.js';
import { redeemPairingCode } from '../src/installer/pairing.js';
import { startRelayBridgeFromEnv } from '../src/relayBridge.js';
import { loadOrCreateHostIdentity } from '../src/identity.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let relay: RelayServerHandle;
let target: Server;
let host: RelayHost;
let relayTarget: { url: string; channel: string; serverKey: string };
let home: string;
const seen: { url: string; body: string }[] = [];

async function until(pick: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!pick()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(async () => {
  seen.length = 0;
  home = mkdtempSync(join(tmpdir(), 'patch-relay-join-'));
  relay = await createRelayServer({ port: 0, host: '127.0.0.1' });
  target = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', body: Buffer.concat(parts).toString() });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/api/auth/daemon/register/await')) {
        res.end(JSON.stringify({ daemonKey: 'DKEY' }));
      } else res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
  const identity = generateServerIdentity();
  host = new RelayHost({
    relayUrl: `ws://127.0.0.1:${relay.port}`,
    identity,
    target: `http://127.0.0.1:${(target.address() as AddressInfo).port}`,
  });
  host.start();
  await until(() => host.status().connected);
  relayTarget = {
    url: `ws://127.0.0.1:${relay.port}`,
    channel: channelFor(identity.publicKey),
    serverKey: toBase64Url(identity.publicKey),
  };
});
afterEach(async () => {
  host.stop();
  await new Promise<void>((r) => target.close(() => r()));
  await relay.close();
  rmSync(home, { recursive: true, force: true });
});

describe('a machine with no route to the server but the relay', () => {
  it('redeems its code through the relay and collects its credential', async () => {
    const opened = await relayFetch(relayTarget);
    try {
      const result = await redeemPairingCode({
        serverUrl: 'http://127.0.0.1:1',
        code: 'NONCE',
        identity: loadOrCreateHostIdentity(home),
        label: 'patch-box',
        fetchImpl: opened.fetchImpl,
      });
      expect(result).toMatchObject({ ok: true, daemonKey: 'DKEY' });
      expect(seen.map((s) => s.url.split('?')[0])).toEqual([
        '/api/auth/daemon/register/complete',
        '/api/auth/daemon/register/await',
      ]);
      expect(JSON.parse(seen[0]!.body)).toMatchObject({ nonce: 'NONCE', label: 'patch-box' });
    } finally {
      opened.close();
    }
  });

  it('then dials a loopback address that carries the host’s requests to the server', async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const patchHome = mkdtempSync(join(tmpdir(), 'patch-relay-'));
    const bridge = await startRelayBridgeFromEnv({
      PATCH_HOME: patchHome,
      PATCH_RELAY_URL: relayTarget.url,
      PATCH_RELAY_CHANNEL: relayTarget.channel,
      PATCH_RELAY_SERVER_KEY: relayTarget.serverKey,
      PATCH_RELAY_BRIDGE_PORT: String(port),
    });
    try {
      expect(bridge!.origin).toBe(`http://127.0.0.1:${port}`);
      const res = await fetch(`http://127.0.0.1:${port}/api/host/host-latest.json`);
      expect(await res.json()).toEqual({ ok: true });
      expect(seen.at(-1)!.url).toBe('/api/host/host-latest.json');
    } finally {
      await bridge!.close();
    }
  });
});
