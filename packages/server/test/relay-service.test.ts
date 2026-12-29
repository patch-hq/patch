// The server reachable through a relay (spec/10 § Relay), end to end: a real
// relay, the real server on a real port, and a device that knows only what the
// pairing code carries.

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { RelayClient } from '@patch/relay';
import { createRelayServer as createRelay, type RelayServerHandle } from '@patch/relay/server';
import type * as Auth from '@patch/auth';
import { generateUserKeypair } from '@patch/auth';
import {
  decode,
  encode,
  parsePairingUri,
  type WireEvent,
  WIRE_PROTOCOL_VERSION,
} from '@patch/wire';
import { buildAll } from '../src/app.js';
import { RELAY_PRE_SIGN_IN_BYTES } from '../src/edge/index.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../src/local-admin.js';
import { RelayService } from '../src/relay-service.js';
import { RELAY_KEY, openServerSecrets } from '../src/server-secrets.js';
import { publishHostBuild, releaseSigner, type ReleaseSigner } from './helpers/signed-release.js';

// A server trusts one signer, the project. Here that is the one this test signs with.
const trusted = vi.hoisted(() => ({ publicKey: '' }));
vi.mock('@patch/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof Auth>();
  return {
    ...actual,
    verifyRelease: (manifest: Uint8Array, signature: string) =>
      actual.verifyRelease(manifest, signature, trusted.publicKey),
  };
});

let signerDir: string;
let signer: ReleaseSigner;
beforeAll(() => {
  signerDir = mkdtempSync(join(tmpdir(), 'patch-relay-signer-'));
  signer = releaseSigner(signerDir);
  trusted.publicKey = signer.publicKey;
});
afterAll(() => rmSync(signerDir, { recursive: true, force: true }));

let dir: string;
let downloads: string;
let relay: RelayServerHandle;
let service: RelayService;
let close: () => Promise<void>;
let base: string;

async function until(pick: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!pick()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const savedEnv = { ...process.env };

beforeEach(async () => {
  // A server with a public address names that in its pairing codes; this one has none.
  delete process.env['PATCH_PUBLIC_URL'];
  delete process.env['PATCH_SERVER_URL'];
  dir = mkdtempSync(join(tmpdir(), 'patch-relay-svc-'));
  // A published host build, which a join command is only given for. Outside the
  // data folder, which holds nothing but the account layout.
  downloads = mkdtempSync(join(tmpdir(), 'patch-relay-downloads-'));
  await publishHostBuild(downloads, signer);
  process.env['PATCH_DOWNLOADS_DIR'] = downloads;
  relay = await createRelay({ port: 0, host: '127.0.0.1' });
  service = new RelayService({
    secrets: openServerSecrets(dir),
    url: `ws://127.0.0.1:${relay.port}`,
  });
  const { app } = await buildAll({
    logger: false,
    dataDir: dir,
    internalToken: 'x'.repeat(32),
    relay: service,
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  service.start(base);
  await until(() => service.status().connected);
  close = async () => {
    service.stop();
    await app.close();
  };
});
afterEach(async () => {
  process.env = { ...savedEnv };
  await close();
  await relay.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
});

const device = () => {
  const info = service.info();
  return RelayClient.connect(
    { url: info.url, channel: info.channel, serverKey: info.serverKey },
    { WebSocket: WebSocket as never },
  );
};
const json = (b: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(b));

describe('RelayService', () => {
  it('makes its identity once, sealed, and uses it again', () => {
    // The plain copy an earlier release reads.
    expect(existsSync(join(dir, 'relay.key'))).toBe(true);
    const again = new RelayService({ secrets: openServerSecrets(dir), url: 'ws://x' });
    expect(again.info().serverKey).toBe(service.info().serverKey);
  });

  it('refuses a sealed value that is not a key, rather than making a new identity under it', () => {
    const secrets = openServerSecrets(dir);
    secrets.set({ [RELAY_KEY]: 'nope' });
    expect(() => new RelayService({ secrets, url: 'ws://x' })).toThrow(/not a relay key/);
  });

  it('refuses a relay address that is not a websocket address', () => {
    expect(
      () =>
        new RelayService({
          secrets: openServerSecrets(mkdtempSync(join(tmpdir(), 'r-'))),
          url: 'https://relay.example',
        }),
    ).toThrow(/ws/);
  });
});

describe('a device with only a pairing code', () => {
  it('pairs through the relay and then uses its credential, over the tunnel', async () => {
    // The owner makes the account and opens a pairing window, as they would on the host.
    const owner = generateUserKeypair();
    const made = await fetch(`${base}/api/auth/account`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [LOCAL_ADMIN_HEADER]: readLocalAdminToken(dir),
      },
      body: JSON.stringify({
        clientType: 'surface-web',
        deviceId: 'device-23',
        devicePublicKey: owner.publicKey,
      }),
    });
    const { credential } = (await made.json()) as { credential: string };
    const started = (await (
      await fetch(`${base}/api/auth/pair/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
        body: '{}',
      })
    ).json()) as { nonce: string; uri: string };

    // The code says: reach me through the relay (this server has no public URL).
    const code = parsePairingUri(started.uri);
    expect(code.server).toBeNull();
    expect(code.relay).toEqual(service.info());

    // The phone knows nothing but the code.
    const phone = await RelayClient.connect(code.relay!, { WebSocket: WebSocket as never });
    const mine = generateUserKeypair();
    const paired = await phone.fetch('/api/auth/pair/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nonce: code.nonce,
        devicePublicKey: mine.publicKey,
        clientType: 'surface-mobile',
        deviceId: 'device-24',
      }),
    });
    expect(paired.status).toBe(200);
    const phoneCredential = (json(paired.body) as { credential: string }).credential;

    const me = await phone.fetch('/api/auth/me', {
      headers: { authorization: `Bearer ${phoneCredential}` },
    });
    expect(me.status).toBe(200);
    expect((json(me.body) as { surface: { surfaceKind: string } }).surface.surfaceKind).toBe(
      'mobile',
    );

    // And the live socket, authenticated the way a surface does it.
    const sock = phone.openSocket('/ws');
    const seen: WireEvent[] = [];
    sock.onmessage = (e) => {
      const raw = typeof e.data === 'string' ? Buffer.from(e.data) : Buffer.from(e.data);
      const event = decode(raw);
      seen.push(event);
      if (event.type === 'auth.challenge') sock.send(encode({ type: 'auth.proof' }));
    };
    await until(() => sock.readyState === 1);
    sock.send(
      encode({
        type: 'hello',
        protocol: WIRE_PROTOCOL_VERSION,
        clientType: 'surface-mobile',
        deviceId: randomUUID(),
        deviceName: 'Test',
        clientVersion: '1',
        auth: phoneCredential,
      }),
    );
    await until(() => seen.some((f) => f.type === 'auth.ok'), 5000);

    // Signed in, so strangers filling the channel take each other's places and not this one.
    const strangers: RelayClient[] = [];
    for (let i = 0; i < 20; i++) strangers.push(await device());
    expect(phone.closed).toBe(false);
    for (const s of strangers) s.close();
    phone.close();
  });

  it('keeps the place of a machine installing with a join code it was issued', async () => {
    const owner = generateUserKeypair();
    const made = await fetch(`${base}/api/auth/account`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [LOCAL_ADMIN_HEADER]: readLocalAdminToken(dir),
      },
      body: JSON.stringify({
        clientType: 'surface-web',
        deviceId: 'device-25',
        devicePublicKey: owner.publicKey,
      }),
    });
    const { credential } = (await made.json()) as { credential: string };
    const { code } = (await (
      await fetch(`${base}/api/auth/daemon/join/start`, {
        method: 'POST',
        headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
        body: '{}',
      })
    ).json()) as { code: string };

    const machine = await device();
    const reported = await machine.fetch('/api/auth/daemon/join/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, stage: 'connected' }),
    });
    expect(reported.status).toBe(200);
    const strangers: RelayClient[] = [];
    for (let i = 0; i < 20; i++) strangers.push(await device());
    expect(machine.closed).toBe(false);
    for (const s of strangers) s.close();
    machine.close();
  });

  it('cannot make the server hold a large message before it signs in', async () => {
    const stranger = await device();
    const sock = stranger.openSocket('/ws');
    let refusal = '';
    sock.onerror = (e) => (refusal = e.message);
    await until(() => sock.readyState === 1);
    sock.send(new Uint8Array(RELAY_PRE_SIGN_IN_BYTES + 1024 * 1024));
    await until(() => refusal !== '');
    expect(refusal).toContain(`more than ${RELAY_PRE_SIGN_IN_BYTES} bytes are waiting`);
    stranger.close();
  });

  it('is turned away from the API when it holds no credential — the tunnel adds no access', async () => {
    const phone = await device();
    const res = await phone.fetch('/api/auth/me');
    expect(res.status).toBe(401);
    phone.close();
  });

  it('can read the relay status only with a credential', async () => {
    const phone = await device();
    expect((await phone.fetch('/api/relay')).status).toBe(401);
    phone.close();
  });
});
