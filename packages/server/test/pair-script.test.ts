// `patch-server pair` (spec/11 § Pairing the first device): the server's own
// administrator asks the RUNNING server for a pairing code. The first run also
// makes the account, so a fresh install needs no other tool.

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { parsePairingUri } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import type { AdministratorsFolder } from '../src/administrator.js';
import { buildAll } from '../src/app.js';
import { LOCAL_ADMIN_HEADER, readLocalAdminToken } from '../src/local-admin.js';
import { listenLocally } from '../src/local-socket.js';
import { leftToReview, pairNewSurface, recoverPairing } from '../src/pair-admin.js';

describe('pairNewSurface', () => {
  let dir: string;
  let base: string;
  let administrator: AdministratorsFolder;
  let jobs: Awaited<ReturnType<typeof buildAll>>['jobs'];
  let close: () => Promise<void>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pair-'));
    // This test's user stands in for root, and its folder for the one only root writes to.
    administrator = { dir, uid: process.getuid!() };
    const { app, jobs: store } = await buildAll({
      logger: false,
      dataDir: dir,
      internalToken: 'x'.repeat(32),
      administrator,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    await listenLocally(app, dir);
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    jobs = store;
    close = () => app.close();
  });
  afterEach(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('on a fresh server makes the account and a code the new surface can redeem', async () => {
    const out = await pairNewSurface({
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

  const paired = async (nonce: string, deviceId: string) => {
    const { credential } = (await (await redeem(nonce, deviceId)).json()) as { credential: string };
    return async () =>
      (await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${credential}` } }))
        .status;
  };

  it('pairs another app once the administrator vouches, and leaves the first signed in', async () => {
    const opts = { dataDir: dir, publicUrl: 'https://patch.example.com', administrator };
    const first = await paired((await pairNewSurface(opts)).nonce, 'device-1');
    const second = await paired((await pairNewSurface(opts)).nonce, 'device-2');
    expect([await first(), await second()]).toEqual([200, 200]);
  });

  it('recovery takes every app off the account, then pairs one', async () => {
    const opts = { dataDir: dir, publicUrl: 'https://patch.example.com' };
    const me = await paired((await pairNewSurface(opts)).nonce, 'device-1');
    jobs.create({
      name: 'theirs\u202e\u001b[2J',
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });
    const out = await recoverPairing({ ...opts, administrator });
    expect(out).toMatchObject({ signedOut: 1, hostsRemoved: 0 });
    // What whoever had the account may have left is named, and cannot draw on the terminal.
    expect(leftToReview(out.left)).toMatch(/^ {2}Jobs: "theirs\\u\{202e\}\\u001b\[2J"$/m);
    expect(leftToReview(out.left)).toMatch(/^ {2}Webhook addresses: /m);
    expect(leftToReview({ Hooks: [] })).toBe('');
    expect(await me()).toBe(401);
    expect((await redeem(parsePairingUri(out.uri).nonce, 'device-2')).status).toBe(200);
  });

  it('recovers nothing on a server with no account', async () => {
    await expect(recoverPairing({ dataDir: dir, administrator })).rejects.toThrow(/no account yet/);
  });

  it('says nothing to a program that takes the port of a server that stopped', async () => {
    const { port } = new URL(base);
    await close();
    let asked = 0;
    const squatter = createServer((_req, res) => {
      asked += 1;
      res.end('{}');
    });
    await new Promise<void>((r) => squatter.listen(Number(port), '127.0.0.1', r));
    close = () => new Promise((r) => squatter.close(() => r()));
    vi.stubEnv('PORT', port);
    onTestFinished(() => void vi.unstubAllEnvs());
    const opts = { dataDir: dir, publicUrl: 'https://patch.example.com' };
    await expect(pairNewSurface(opts)).rejects.toThrow(/no Patch server is answering/);
    await expect(recoverPairing({ ...opts, administrator })).rejects.toThrow(
      /no Patch server is answering/,
    );
    expect(asked).toBe(0);
  });

  it('opens another code later, and leaves no credential in the data folder', async () => {
    const pair = () => pairNewSurface({ dataDir: dir, publicUrl: 'https://patch.example.com' });
    await pair();
    // As an earlier release left it.
    writeFileSync(join(dir, 'admin.credential'), 'kept', { mode: 0o600 });
    const again = await pair();
    expect(again.createdAccount).toBe(false);
    expect(parsePairingUri(again.uri).nonce).toBeTruthy();
    expect(existsSync(join(dir, 'admin.credential'))).toBe(false);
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
      dataDir: dir,
      publicUrl: 'https://patch.example.com',
    });
    expect(out.createdAccount).toBe(false);
    expect(parsePairingUri(out.uri).nonce).toBeTruthy();
  });

  it('writes http origins as such so a scanner does not assume https', async () => {
    const out = await pairNewSurface({
      dataDir: dir,
      publicUrl: 'http://192.168.1.20:3000',
    });
    expect(out.uri).toBe(
      `patch-pair://192.168.1.20:3000?nonce=${encodeURIComponent(parsePairingUri(out.uri).nonce)}&s=http`,
    );
  });
});
