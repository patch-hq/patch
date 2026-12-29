// Add a computer or server (spec/10 § Host registration, spec/11 § Host
// installation): the server mints one command carrying a single-use code, for a
// server with a public address and for one reachable only through a relay, and
// the installer's reports come back to the surface that showed it.

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Auth from '@patch/auth';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { parsePairingUri } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { builtRelease, releaseSigner, type ReleaseSigner } from './helpers/signed-release.js';
import type { RelayService } from '../src/relay-service.js';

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

const INSTALL_SCRIPT = '#!/bin/sh\necho "the signed script ran with $PATCH_JOIN_CODE"\n';

const relay = {
  info: () => ({ url: 'wss://relay.example', channel: 'chan', serverKey: 'server-key' }),
} as unknown as RelayService;

describe('Add a computer or server', () => {
  let dir: string;
  let downloads: string;
  let signerDir: string;
  let signer: ReleaseSigner;
  beforeAll(() => {
    signerDir = mkdtempSync(join(tmpdir(), 'patch-join-signer-'));
    signer = releaseSigner(signerDir);
    trusted.publicKey = signer.publicKey;
  });
  afterAll(() => rmSync(signerDir, { recursive: true, force: true }));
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

  const publish = async (version = '1.2.3', stable?: 'stable') => {
    const files = { ...builtRelease(version), 'install-host.sh': INSTALL_SCRIPT };
    for (const [name, body] of Object.entries(await signer.sign(files, version, stable))) {
      writeFileSync(join(downloads, name), body);
    }
    writeFileSync(join(downloads, 'host-latest.json'), JSON.stringify({ version, artifacts: [] }));
  };

  /** The address and the code in a relay-only command. */
  const partsOf = (command: string) => {
    const m = /^PATCH_JOIN_CODE='([^']+)' sh -c '[^']*curl -fsSL (\S+) [^']*'$/.exec(command);
    if (!m) throw new Error(`not a relay-only command: ${command}`);
    return { code: m[1]!, url: m[2]! };
  };

  /** Runs `command` as the new machine would, with `served` as GitHub's answer. */
  const runWith = (command: string, served: string) => {
    writeFileSync(join(dir, 'served'), served);
    // `curl -fsSL <url> -o <file>`
    writeFileSync(join(dir, 'curl'), `#!/bin/sh\nexec cp "${join(dir, 'served')}" "$4"\n`, {
      mode: 0o755,
    });
    return spawnSync('sh', ['-c', command], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env['PATH']}` },
    });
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
    await publish();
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
    await publish('1.2.3');
    const t = await boot(true);
    try {
      const body = (await t.start()).json();
      expect(body.via).toBe('relay');
      const { code, url } = partsOf(body.command);
      expect(url).toBe(
        'https://github.com/patch-hq/patch/releases/download/dev-1.2.3/install-host.sh',
      );
      const parsed = parsePairingUri(code);
      expect(parsed.nonce).toBe(body.code);
      expect(parsed.relay).toEqual(relay.info());
      expect(parsed.release).toBe('dev-1.2.3');
    } finally {
      await t.app.close();
    }
  });

  it('names the release the server itself serves from, on the stable channel too', async () => {
    await publish('2.0.1', 'stable');
    const t = await boot(true);
    try {
      const body = (await t.start()).json();
      const { code, url } = partsOf(body.command);
      expect(url).toBe(
        'https://github.com/patch-hq/patch/releases/download/v2.0.1/install-host.sh',
      );
      expect(parsePairingUri(code).release).toBe('v2.0.1');
      expect(body.command).not.toMatch(/dev-/);
    } finally {
      await t.app.close();
    }
  });

  it('gives a relay-only command that runs the script only as the release signed it', async () => {
    await publish();
    const t = await boot(true);
    try {
      const { command } = (await t.start()).json();
      const swapped = runWith(command, INSTALL_SCRIPT.replace('signed', 'swapped'));
      expect(swapped.stdout).toBe('');
      expect(swapped.stderr).toMatch(/not the one your server names; nothing was run/);
      expect(swapped.status).toBe(65);

      const genuine = runWith(command, INSTALL_SCRIPT);
      expect(genuine.stdout).toBe(`the signed script ran with ${partsOf(command).code}\n`);
      expect(genuine.status).toBe(0);
    } finally {
      await t.app.close();
    }
  });

  it('refuses a relay-only command when no signed release names its install script', async () => {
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
    await publish();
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
    await publish();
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
    await publish();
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
    await publish();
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
    await publish();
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
    await publish();
    const t = await boot(true);
    try {
      expect((await t.status('unissued')).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});
