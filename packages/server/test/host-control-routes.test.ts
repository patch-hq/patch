// REST doors for host controls (`patch hosts … --host`): each relays its wire
// frame to the named host, and refuses an unknown, offline or malformed one.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('host control routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-host-control-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(7));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-ctl',
      surfaceKind: 'terminal',
      label: 'cli',
      issuedAt: 1,
    });
    registry.setDaemonKey({ hostId: 'host-b', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-ctl',
      surfaceKind: 'terminal',
      label: 'cli',
    });
    const link = new InProcessHostLink();
    const built = await buildAll({ dataDir: dir, registry, hostLink: link, jobsWatch: false });
    return { app: built.app, link, headers: { authorization: `Bearer ${jwt}` } };
  }

  const cases = [
    ['/api/hosts/components/install', { componentId: 'whisper' }, 'host.component_install'],
    ['/api/hosts/components/remove', { componentId: 'whisper' }, 'host.component_remove'],
    ['/api/folders/add', { path: '/srv/work' }, 'host.folder_add'],
    ['/api/folders/remove', { path: '/srv/work' }, 'host.folder_remove'],
    ['/api/hosts/claude-settings', { text: '{}' }, 'host.claude_settings_set'],
    [
      '/api/hosts/claude-settings/memory/delete',
      { project: 'p', file: 'f.md' },
      'host.claude_memory_delete',
    ],
  ] as const;

  for (const [url, body, type] of cases) {
    it(`${url} relays ${type} to the named host`, async () => {
      const { app, link, headers } = await boot();
      try {
        link.addOnlineHost('host-b');
        const res = await app.inject({
          method: 'POST',
          url,
          headers,
          payload: { ...body, hostId: 'host-b' },
        });
        expect(res.statusCode).toBe(202);
        expect(link.sent).toContainEqual(
          expect.objectContaining({
            hostId: 'host-b',
            event: { type, hostId: 'host-b', ...body },
          }),
        );
      } finally {
        await app.close();
      }
    });
  }

  it('refuses a component the host does not offer instead of a silent 202', async () => {
    const { app, link, headers } = await boot();
    try {
      link.addOnlineHost('host-b');
      link.emit(
        {
          type: 'host.host',
          voiceLocal: { whisper: false, parakeet: false, kokoro: false },
          voiceCatalog: {},
          autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
          autoJobUsage: [],
          hostId: 'host-b',
          hostName: 'box-b',
          platform: 'linux',
          arch: 'x64',
          hostVersion: '0.0.0',
          updateAvailable: false,
          permissionModeDefault: 'auto',
          permissionOverrides: 0,
          runsManager: false,
          audioRelayHost: '127.0.0.1:3003',
          backends: [],
          components: [{ id: 'whisper', label: 'Whisper', bytes: 1, state: 'not-installed' }],
        } as never,
        'host-b',
      );
      const sentBefore = link.sent.length;
      const bad = await app.inject({
        method: 'POST',
        url: '/api/hosts/components/install',
        headers,
        payload: { componentId: 'bogus', hostId: 'host-b' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe('component_not_offered');
      expect(link.sent.length).toBe(sentBefore);
      const ok = await app.inject({
        method: 'POST',
        url: '/api/hosts/components/install',
        headers,
        payload: { componentId: 'whisper', hostId: 'host-b' },
      });
      expect(ok.statusCode).toBe(202);
    } finally {
      await app.close();
    }
  });

  it('refuses unknown, offline, malformed and unauthenticated calls without sending', async () => {
    const { app, link, headers } = await boot();
    try {
      const url = '/api/hosts/components/install';
      const payload = { componentId: 'whisper' };
      const unknown = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...payload, hostId: 'nope' },
      });
      expect(unknown.statusCode).toBe(404);
      const offline = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...payload, hostId: 'host-b' },
      });
      expect(offline.statusCode).toBe(503);
      const malformed = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { hostId: 'host-b' },
      });
      expect(malformed.statusCode).toBe(400);
      const anon = await app.inject({
        method: 'POST',
        url,
        payload: { ...payload, hostId: 'host-b' },
      });
      expect(anon.statusCode).toBe(401);
      expect(link.sent.filter((f) => f.event.type.startsWith('host.'))).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('GET /api/hosts/claude-settings needs a host and a published snapshot', async () => {
    const { app, headers } = await boot();
    try {
      const url = '/api/hosts/claude-settings';
      expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(400);
      expect(
        (await app.inject({ method: 'GET', url: `${url}?hostId=nope`, headers })).statusCode,
      ).toBe(404);
      const none = await app.inject({ method: 'GET', url: `${url}?hostId=host-b`, headers });
      expect(none.statusCode).toBe(404);
      expect(none.json().error).toBe('no_snapshot');
    } finally {
      await app.close();
    }
  });
});
