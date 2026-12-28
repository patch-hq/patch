// `patch-server pair` (spec/11 § Pairing the first device): the server's own
// administrator asks the RUNNING server for a pairing code. The first run also
// makes the account, so a fresh install needs no other tool.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { parsePairingUri } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../src/local-admin.js';
import { pairNewSurface, recoverPairing } from '../src/pair-admin.js';

describe('pairNewSurface', () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pair-'));
    const { app } = await buildAll({ logger: false, dataDir: dir, internalToken: 'x'.repeat(32) });
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    close = () => app.close();
  });
  afterEach(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('on a fresh server makes the account and a code the new surface can redeem', async () => {
    const out = await pairNewSurface({
      baseUrl: base,
      dataDir: dir,
      publicUrl: 'https://patch.example.com',
    });
    expect(out.createdAccount).toBe(true);
    const payload = parsePairingUri(out.uri);
    expect(payload.server).toBe('https://patch.example.com');
    expect(out.expiresAt).toBeGreaterThan(Date.now());

    const kp = generateUserKeypair();
    const res = await fetch(`${base}/api/auth/pair/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nonce: payload.nonce,
        devicePublicKey: kp.publicKey,
        clientType: 'surface-mobile',
        deviceId: 'device-22',
      }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { credential: string }).credential).toMatch(/^eyJ/);
  });

  const redeem = (nonce: string, deviceId: string) =>
    fetch(`${base}/api/auth/pair/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nonce,
        devicePublicKey: generateUserKeypair().publicKey,
        clientType: 'surface-mobile',
        deviceId,
      }),
    });

  it('pairs no second app, and says how: from an app, or by --recover, which does', async () => {
    const opts = { baseUrl: base, dataDir: dir, publicUrl: 'https://patch.example.com' };
    const first = await redeem((await pairNewSurface(opts)).nonce, 'device-1');
    const { credential } = (await first.json()) as { credential: string };
    const me = async () =>
      (await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${credential}` } }))
        .status;
    await expect(pairNewSurface(opts)).rejects.toThrow(
      /approve it from an app that is already signed in\. .*--recover: it signs every app out/,
    );
    expect(await me()).toBe(200);

    // The server's own credential is not needed for it.
    rmSync(join(dir, 'admin.credential'));
    const out = await recoverPairing(opts);
    expect(out.signedOut).toBe(1);
    expect(await me()).toBe(401);
    expect((await redeem(parsePairingUri(out.uri).nonce, 'device-2')).status).toBe(200);
  });

  it('recovers nothing on a server with no account', async () => {
    await expect(recoverPairing({ baseUrl: base, dataDir: dir })).rejects.toThrow(/no account yet/);
  });

  it('reaches a server listening on a Unix socket', async () => {
    const sock = join(dir, 'pair.sock');
    const dir2 = mkdtempSync(join(tmpdir(), 'patch-pair-sock-'));
    const built = await buildAll({ logger: false, dataDir: dir2, internalToken: 'x'.repeat(32) });
    await built.app.listen({ path: sock });
    try {
      const out = await pairNewSurface({
        baseUrl: `unix:${sock}`,
        dataDir: dir2,
        publicUrl: 'https://patch.example.com',
      });
      expect(out.createdAccount).toBe(true);
      expect(parsePairingUri(out.uri).server).toBe('https://patch.example.com');
    } finally {
      await built.app.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('keeps its own credential, mode 600, and uses it for the next code', async () => {
    await pairNewSurface({ baseUrl: base, dataDir: dir, publicUrl: 'https://patch.example.com' });
    const file = join(dir, 'admin.credential');
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = await pairNewSurface({
      baseUrl: base,
      dataDir: dir,
      publicUrl: 'https://patch.example.com',
    });
    expect(again.createdAccount).toBe(false);
    expect(parsePairingUri(again.uri).nonce).toBeTruthy();
  });

  it('pairs on a server whose account the CLI made', async () => {
    const res = await fetch(`${base}/api/auth/account`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [LOCAL_ADMIN_HEADER]: readLocalAdminToken(dir),
      },
      body: JSON.stringify({
        clientType: 'surface-cli',
        deviceId: 'cli',
        devicePublicKey: generateUserKeypair().publicKey,
      }),
    });
    expect(res.status).toBe(200);
    const out = await pairNewSurface({
      baseUrl: base,
      dataDir: dir,
      publicUrl: 'https://patch.example.com',
    });
    expect(out.createdAccount).toBe(false);
    expect(parsePairingUri(out.uri).nonce).toBeTruthy();
  });

  it('replaces the CLI-kind credential an earlier release kept, which may not pair', async () => {
    const res = await fetch(`${base}/api/auth/account`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [LOCAL_ADMIN_HEADER]: readLocalAdminToken(dir),
      },
      body: JSON.stringify({
        clientType: 'surface-cli',
        deviceId: 'server-admin:old',
        devicePublicKey: generateUserKeypair().publicKey,
        label: 'server-admin',
      }),
    });
    const { credential } = (await res.json()) as { credential: string };
    const file = join(dir, 'admin.credential');
    writeFileSync(file, credential, { mode: 0o600 });
    const pair = () =>
      pairNewSurface({ baseUrl: base, dataDir: dir, publicUrl: 'https://patch.example.com' });
    expect(parsePairingUri((await pair()).uri).nonce).toBeTruthy();
    const kept = readFileSync(file, 'utf8');
    expect(kept).not.toBe(credential);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await pair();
    expect(readFileSync(file, 'utf8')).toBe(kept);
  });

  it('refuses a stale credential rather than making a second account', async () => {
    await pairNewSurface({ baseUrl: base, dataDir: dir, publicUrl: 'https://patch.example.com' });
    const file = join(dir, 'admin.credential');
    const jwt = readFileSync(file, 'utf8');
    await fetch(`${base}/api/auth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt.trim()}` },
      body: JSON.stringify({
        id: JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()).surface_id,
      }),
    });
    await expect(
      pairNewSurface({ baseUrl: base, dataDir: dir, publicUrl: 'https://patch.example.com' }),
    ).rejects.toThrow(/credential/);
  });

  it('writes http origins as such so a scanner does not assume https', async () => {
    const out = await pairNewSurface({
      baseUrl: base,
      dataDir: dir,
      publicUrl: 'http://192.168.1.20:3000',
    });
    expect(out.uri).toBe(
      `patch-pair://192.168.1.20:3000?nonce=${encodeURIComponent(parsePairingUri(out.uri).nonce)}&s=http`,
    );
  });
});
