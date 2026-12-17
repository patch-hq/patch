// GET /api/server — the machine, version and data folder the Settings → Server page shows.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { cachedBytes, directoryBytes } from '../src/areas/server-info.js';
import { Registry } from '../src/registry.js';
import { VERSION } from '../src/version.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-server-info-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function boot() {
  const user = generateUserKeypair(() => new Uint8Array(32).fill(16));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: user });
  registry.upsertSurface({ surfaceId: 'srf-si', surfaceKind: 'web', label: 'web', issuedAt: 1 });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: user.privateKey,
    surfaceId: 'srf-si',
    surfaceKind: 'web',
    label: 'web',
  });
  const built = await buildAll({
    dataDir: dir,
    registry,
    hostLink: new InProcessHostLink(),
    jobsWatch: false,
  });
  return { app: built.app, auth: { authorization: `Bearer ${jwt}` } };
}

describe('/api/server', () => {
  it('needs a credential', async () => {
    const { app } = await boot();
    expect((await app.inject({ method: 'GET', url: '/api/server' })).statusCode).toBe(401);
  });

  it('reports the version, the machine, the data folder and its size', async () => {
    const { app, auth } = await boot();
    const res = await app.inject({ method: 'GET', url: '/api/server', headers: auth });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ version: VERSION, dataDir: dir });
    expect(body.machine).toEqual(expect.any(String));
    expect(body.machine).not.toBe('');
    expect(body.dataBytes).toBeGreaterThan(0);
  });

  it('reports the backup: on, with no snapshot yet', async () => {
    const { app, auth } = await boot();
    const { backup } = (
      await app.inject({ method: 'GET', url: '/api/server', headers: auth })
    ).json();
    expect(backup).toMatchObject({ enabled: true, onDataDisk: true });
  });
});

describe('directoryBytes', () => {
  it('adds up every file in every folder', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'x'), '12345');
    writeFileSync(join(dir, 'a', 'y'), '123');
    writeFileSync(join(dir, 'a', 'b', 'z'), '12');
    expect(await directoryBytes(dir)).toBe(10);
  });

  it('skips what has gone and fails on anything else', async () => {
    await expect(directoryBytes(join(dir, 'missing', 'deeper', 'file'))).resolves.toBe(0);
    writeFileSync(join(dir, 'file'), 'x');
    await expect(directoryBytes(join(dir, 'file'))).rejects.toThrow();
  });
});

describe('cachedBytes', () => {
  it('measures once inside the window and again after it', async () => {
    let t = 0;
    let calls = 0;
    const read = cachedBytes(
      async () => ++calls,
      1000,
      () => t,
    );
    expect(await read()).toBe(1);
    t = 999;
    expect(await read()).toBe(1);
    t = 1000;
    expect(await read()).toBe(2);
  });

  it('does not keep a failed measurement', async () => {
    let calls = 0;
    const read = cachedBytes(async () => {
      if (++calls === 1) throw new Error('disk gone');
      return 7;
    });
    await expect(read()).rejects.toThrow('disk gone');
    expect(await read()).toBe(7);
  });
});
