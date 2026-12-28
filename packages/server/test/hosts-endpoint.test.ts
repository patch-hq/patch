// GET /api/hosts — the host registry (spec/01 § Endpoints).
//
// The endpoint was listed in the spec and did not exist at all: the server
// answered `route not found`, so nothing could enumerate the account's hosts
// over REST, and a host had no way to answer `patch_list_hosts` for its chats.
//
// It is authed by a daemonKey AS WELL AS a surface credential precisely because
// the host is a legitimate caller with no surface credential to present.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential, mintDaemonKey } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('GET /api/hosts', () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof buildAll>>['app'];
  let surfaceJwt: string;
  let hostJwt: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-hosts-ep-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-hosts',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'host-a', publicKey: user.publicKey, issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'host-b', publicKey: user.publicKey, issuedAt: 1 });
    surfaceJwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-hosts',
      surfaceKind: 'web',
      label: 'browser',
    });
    hostJwt = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'host-a',
      label: 'host-a',
    });
    const built = await buildAll({
      dataDir: dir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
    });
    app = built.app;
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists every registered host for a surface credential', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/hosts',
      headers: { authorization: `Bearer ${surfaceJwt}` },
    });
    expect(res.statusCode).toBe(200);
    const ids = res.json().hosts.map((h: { hostId: string }) => h.hostId);
    expect(ids).toContain('host-a');
    expect(ids).toContain('host-b');
  });

  it('accepts a daemonKey too — a host has no surface credential to present', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/hosts',
      headers: { authorization: `Bearer ${hostJwt}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().hosts.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses an unauthenticated caller and a garbage credential', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/hosts' })).statusCode).toBe(401);
    const bad = await app.inject({
      method: 'GET',
      url: '/api/hosts',
      headers: { authorization: 'Bearer not-a-jwt' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('says what it knows about a host that has never connected, and invents nothing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/hosts',
      headers: { authorization: `Bearer ${surfaceJwt}` },
    });
    const hostA = res.json().hosts.find((h: { hostId: string }) => h.hostId === 'host-a');
    // Never spoken: no self-description, so no name and not online — rather
    // than a fabricated label or the other host's description.
    expect(hostA.hostName).toBeNull();
    expect(hostA.online).toBe(false);
  });
});

// spec/11 § Host installation: the SERVER is the single source of the
// one-line install command. A surface that composes it from its own idea of the
// server's address gives a phone and a desktop two different commands, and both
// can be wrong.
describe('GET /api/daemon/install-command', () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof buildAll>>['app'];
  let jwt: string;

  beforeAll(async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example';
    dir = mkdtempSync(join(tmpdir(), 'patch-installcmd-'));
    const user = generateUserKeypair(() => new Uint8Array(32).fill(9));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-i',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-i',
      surfaceKind: 'web',
      label: 'browser',
    });
    const built = await buildAll({
      dataDir: dir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
    });
    app = built.app;
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env['PATCH_PUBLIC_URL'];
  });

  it('refuses before anything has been published, rather than inventing a command', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/daemon/install-command?os=macos',
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('nothing_published');
  });

  it('rejects an operating system it does not build for, naming the value', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/daemon/install-command?os=windows',
      headers: { authorization: `Bearer ${jwt}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('windows');
  });

  it('requires a credential', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/daemon/install-command?os=macos' });
    expect(res.statusCode).toBe(401);
  });
});

// spec/17 § Hosts and the CLI: rename is SERVER-owned even when the
// command naming it runs on that very host, because the registry holds the
// name. The route did not exist, so the CLI's own command would have 404'd.
describe('server-owned host controls', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-hostctl-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(dataDir = dir) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(11));
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-c', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'host-a', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-c',
      surfaceKind: 'web',
      label: 'b',
    });
    const built = await buildAll({
      dataDir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
    });
    return { app: built.app, jwt, registry };
  }

  it('renames a host and the registry keeps it', async () => {
    const { app, jwt, registry } = await boot();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/rename',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { hostId: 'host-a', hostName: 'laptop' },
      });
      expect(res.statusCode).toBe(200);
      expect(registry.hostName('host-a')).toBe('laptop');
    } finally {
      await app.close();
    }
  });

  describe('refusals, which change nothing', () => {
    let groupDir: string;
    let app: Awaited<ReturnType<typeof boot>>['app'];
    let jwt: string;
    beforeAll(async () => {
      groupDir = mkdtempSync(join(tmpdir(), 'patch-hostctl-refuse-'));
      ({ app, jwt } = await boot(groupDir));
    });
    afterAll(async () => {
      await app.close();
      rmSync(groupDir, { recursive: true, force: true });
    });

    it('refuses an empty rename rather than leaving a nameless host', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/rename',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { hostId: 'host-a', hostName: '   ' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_name');
    });

    it('refuses a host that is not registered, naming it', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/rename',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { hostId: 'host-zzz', hostName: 'x' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().hostId).toBe('host-zzz');
    });

    it('requires a credential', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/rename',
        payload: { hostId: 'host-a', hostName: 'x' },
      });
      expect(res.statusCode).toBe(401);
    });
  });
});

describe('POST /api/hosts/update', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-hosts-update-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(dataDir = dir) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dataDir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-upd',
      surfaceKind: 'terminal',
      label: 'cli',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'host-a', publicKey: user.publicKey, issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'host-b', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-upd',
      surfaceKind: 'terminal',
      label: 'cli',
    });
    const link = new InProcessHostLink();
    const built = await buildAll({ dataDir, registry, hostLink: link, jobsWatch: false });
    return { app: built.app, link, jwt };
  }

  it('relays host.update to the named machine', async () => {
    const { app, link, jwt } = await boot();
    try {
      link.addOnlineHost('host-b');
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/update',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { hostId: 'host-b' },
      });
      expect(res.statusCode).toBe(202);
      expect(link.sent).toContainEqual(
        expect.objectContaining({
          hostId: 'host-b',
          event: { type: 'host.update', hostId: 'host-b' },
        }),
      );
    } finally {
      await app.close();
    }
  });

  describe('refusals, which send nothing', () => {
    let groupDir: string;
    let app: Awaited<ReturnType<typeof boot>>['app'];
    let link: InProcessHostLink;
    let jwt: string;
    beforeAll(async () => {
      groupDir = mkdtempSync(join(tmpdir(), 'patch-hosts-update-refuse-'));
      ({ app, link, jwt } = await boot(groupDir));
    });
    afterAll(async () => {
      await app.close();
      rmSync(groupDir, { recursive: true, force: true });
    });

    it('names an unregistered machine and an offline one instead of sending', async () => {
      const headers = { authorization: `Bearer ${jwt}` };
      const unknown = await app.inject({
        method: 'POST',
        url: '/api/hosts/update',
        headers,
        payload: { hostId: 'nope' },
      });
      expect(unknown.statusCode).toBe(404);
      const offline = await app.inject({
        method: 'POST',
        url: '/api/hosts/update',
        headers,
        payload: { hostId: 'host-b' },
      });
      expect(offline.statusCode).toBe(503);
      expect(offline.json().error).toBe('host_offline');
      expect(link.sent.filter((f) => f.event.type === 'host.update')).toHaveLength(0);
    });

    it('refuses an unauthenticated caller', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/hosts/update',
        payload: { hostId: 'host-a' },
      });
      expect(res.statusCode).toBe(401);
    });
  });
});
