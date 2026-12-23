// Add a computer or server (spec/10 § Host registration, spec/11 § Host
// installation): the server mints one command carrying a single-use code, for a
// server with a public address and for one reachable only through a relay, and
// the installer's reports come back to the surface that showed it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { parsePairingUri } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { RelayService } from '../src/relay-service.js';

const relay = {
  info: () => ({ url: 'wss://relay.example', channel: 'chan', serverKey: 'server-key' }),
} as unknown as RelayService;

describe('Add a computer or server', () => {
  let dir: string;
  let downloads: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-join-'));
    downloads = mkdtempSync(join(tmpdir(), 'patch-join-downloads-'));
    process.env['PATCH_DOWNLOADS_DIR'] = downloads;
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env['PATCH_PUBLIC_URL'];
    delete process.env['PATCH_SERVER_URL'];
    delete process.env['PATCH_DOWNLOADS_DIR'];
  });

  const publish = (version = '1.2.3', tag = `dev-${version}`) => {
    writeFileSync(join(downloads, 'host-latest.json'), JSON.stringify({ version, artifacts: [] }));
    // What the release mirror records about the release it served these files from.
    writeFileSync(
      join(downloads, 'release-mirror.json'),
      JSON.stringify({ tag, version, mirroredAt: '2026-12-01T00:00:00Z' }),
    );
  };

  async function boot(withRelay: boolean) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(5));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-j', surfaceKind: 'web', label: 'b', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-j',
      surfaceKind: 'web',
      label: 'b',
    });
    const built = await buildAll({
      dataDir: dir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
      ...(withRelay ? { relay } : {}),
    });
    const auth = { authorization: `Bearer ${jwt}` };
    return {
      app: built.app,
      auth,
      start: () =>
        built.app.inject({ method: 'POST', url: '/api/auth/daemon/join/start', headers: auth }),
      status: (code: string) =>
        built.app.inject({
          method: 'POST',
          url: '/api/auth/daemon/join/status',
          headers: auth,
          payload: { code },
        }),
      progress: (body: unknown) =>
        built.app.inject({
          method: 'POST',
          url: '/api/auth/daemon/join/progress',
          payload: body as object,
        }),
    };
  }

  it('gives a public-address server a command that names the code and nothing else', async () => {
    process.env['PATCH_PUBLIC_URL'] = 'https://patch.example/';
    publish();
    const t = await boot(false);
    try {
      const res = await t.start();
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.via).toBe('public');
      expect(body.command).toBe(
        `curl -fsSL https://patch.example/api/daemon/install.sh | PATCH_JOIN_CODE='${body.code}' sh`,
      );
      expect(body.expiresAt - Date.now()).toBeGreaterThan(14 * 60 * 1000);
      expect(body.expiresAt - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    } finally {
      await t.app.close();
    }
  });

  it('gives a relay-only server a command whose code carries the relay and the release', async () => {
    publish('1.2.3');
    const t = await boot(true);
    try {
      const body = (await t.start()).json();
      expect(body.via).toBe('relay');
      const m = /^curl -fsSL (\S+) \| PATCH_JOIN_CODE='([^']+)' sh$/.exec(body.command);
      expect(m).not.toBeNull();
      expect(m![1]).toBe(
        'https://github.com/patch-hq/patch/releases/download/dev-1.2.3/install-host.sh',
      );
      const parsed = parsePairingUri(m![2]!);
      expect(parsed.nonce).toBe(body.code);
      expect(parsed.relay).toEqual(relay.info());
      expect(parsed.release).toBe('dev-1.2.3');
    } finally {
      await t.app.close();
    }
  });

  it('names the release the server itself serves from, on the stable channel too', async () => {
    publish('2.0.1', 'v2.0.1');
    const t = await boot(true);
    try {
      const body = (await t.start()).json();
      const m = /^curl -fsSL (\S+) \| PATCH_JOIN_CODE='([^']+)' sh$/.exec(body.command);
      expect(m![1]).toBe(
        'https://github.com/patch-hq/patch/releases/download/v2.0.1/install-host.sh',
      );
      expect(parsePairingUri(m![2]!).release).toBe('v2.0.1');
      expect(body.command).not.toMatch(/dev-/);
    } finally {
      await t.app.close();
    }
  });

  it('refuses a relay-only command when the release it came from is not recorded', async () => {
    writeFileSync(join(downloads, 'host-latest.json'), JSON.stringify({ version: '1.2.3' }));
    const t = await boot(true);
    try {
      const res = await t.start();
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('release_unknown');
    } finally {
      await t.app.close();
    }
  });

  it('says a failed release check is that, not that nothing is published', async () => {
    const mirror = await import('../src/release-mirror.js');
    const t = await boot(true);
    try {
      // The mirror tried GitHub and was refused.
      const stop = mirror.startReleaseMirror(
        {
          repo: 'patch-hq/patch',
          channel: () => 'stable',
          downloadsDir: downloads,
          fetchImpl: (async () => new Response('rate limited', { status: 403 })) as typeof fetch,
        },
        3_600_000,
      );
      await vi.waitFor(() => expect(mirror.releaseCheckProblem()).toMatch(/403/));
      stop();
      const res = await t.start();
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('release_check_failed');
      expect(res.json().message).toMatch(/403/);
    } finally {
      mirror.resetReleaseCheckProblem();
      await t.app.close();
    }
  });

  it('refuses a server nobody else can reach, saying why', async () => {
    publish();
    const t = await boot(false);
    try {
      const res = await t.start();
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('no_address');
    } finally {
      await t.app.close();
    }
  });

  it('refuses when no host build is published, saying why', async () => {
    const t = await boot(true);
    try {
      const res = await t.start();
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('nothing_published');
    } finally {
      await t.app.close();
    }
  });

  it('needs a credential to mint or read, but not to report', async () => {
    publish();
    const t = await boot(true);
    try {
      expect(
        (await t.app.inject({ method: 'POST', url: '/api/auth/daemon/join/start' })).statusCode,
      ).toBe(401);
      expect(
        (
          await t.app.inject({
            method: 'POST',
            url: '/api/auth/daemon/join/status',
            payload: { code: 'x' },
          })
        ).statusCode,
      ).toBe(401);
      const { code } = (await t.start()).json();
      expect((await t.progress({ code, stage: 'connected' })).statusCode).toBe(200);
      // A code that was never issued opens nothing.
      expect((await t.progress({ code: 'nope', stage: 'connected' })).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });

  it('takes the code in a body, and tells a surface that puts it in the URL to update', async () => {
    publish();
    const t = await boot(true);
    try {
      const { code } = (await t.start()).json();
      const old = await t.app.inject({
        method: 'GET',
        url: `/api/auth/daemon/join/status?code=${encodeURIComponent(code)}`,
        headers: t.auth,
      });
      expect(old.statusCode).toBe(426);
      expect(old.json().message).toContain('Update Patch');
      const none = await t.app.inject({
        method: 'POST',
        url: '/api/auth/daemon/join/status',
        headers: t.auth,
      });
      expect(none.statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });

  it('reports the installer’s stages in order and never walks back', async () => {
    publish();
    const t = await boot(true);
    try {
      const { code } = (await t.start()).json();
      expect((await t.status(code)).json().stage).toBe('waiting');
      await t.progress({ code, stage: 'connected', name: 'build-box' });
      await t.progress({ code, stage: 'download', bytes: 5_000_000, total: 80_000_000 });
      expect((await t.status(code)).json()).toMatchObject({
        stage: 'download',
        bytes: 5_000_000,
        total: 80_000_000,
        name: 'build-box',
      });
      await t.progress({ code, stage: 'start' });
      await t.progress({ code, stage: 'download', bytes: 6_000_000 });
      expect((await t.status(code)).json().stage).toBe('start');
      await t.progress({ code, stage: 'done', hostId: 'host-x' });
      const done = (await t.status(code)).json();
      expect(done.stage).toBe('done');
      expect(done.hostId).toBe('host-x');
    } finally {
      await t.app.close();
    }
  });

  it('says a failure in the installer’s own words', async () => {
    publish();
    const t = await boot(true);
    try {
      const { code } = (await t.start()).json();
      await t.progress({ code, stage: 'failed', message: 'no space left on device' });
      expect((await t.status(code)).json()).toMatchObject({
        stage: 'failed',
        message: 'no space left on device',
      });
    } finally {
      await t.app.close();
    }
  });

  it('knows nothing of a code it never issued', async () => {
    publish();
    const t = await boot(true);
    try {
      expect((await t.status('unissued')).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});
