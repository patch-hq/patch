// A host that restarts on a new version and attaches again describes itself afresh;
// every surface's roster must then carry the new description, not the one it gave last time.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintDaemonKey, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-host-reattach-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const describeAs = (hostVersion: string, chatFolders?: Record<string, string>) =>
  ({
    type: 'host.host',
    voiceLocal: { whisper: false, parakeet: false, kokoro: false },
    voiceCatalog: {},
    autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
    hostId: 'host-a',
    hostName: 'box-a',
    platform: 'linux',
    arch: 'x64',
    hostVersion,
    updateAvailable: false,
    permissionModeDefault: 'auto',
    backends: [],
    components: [],
    harnessMemoryEnabled: true,
    unsupportedMcpEntries: [],
    keepAwakeOnAc: false,
    voiceUsage: {
      monthUsd: 0,
      monthCalls: 0,
      allUsd: 0,
      allCalls: 0,
      monthTokens: 0,
      allTokens: 0,
      monthSubscriptionTokens: 0,
      allSubscriptionTokens: 0,
      monthCredits: 0,
      allCredits: 0,
    },
    questionExpiry: false,
    questionExpirySeconds: 60,
    mcpTools: {},
    ...(chatFolders ? { chatFolders } : {}),
  }) as never;

describe('a host that attaches again', () => {
  it('replaces the description it gave before, for the roster and for a surface joining later', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(92));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'host-a', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-1',
      surfaceKind: 'web',
      label: 'web',
    });
    const built = await buildAll({ logger: false as never, registry, jobsWatch: false });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(built.app.server.address() as AddressInfo).port}/ws`;
    const key = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'host-a',
      label: 'a',
    });
    const attach = async () => {
      const host = new WireTestClient({ url, clientType: 'host', auth: key });
      await host.connect();
      await host.waitFor('auth.ok');
      return host;
    };
    const versions = async (): Promise<string[]> =>
      (
        await built.app.inject({
          method: 'GET',
          url: '/api/hosts',
          headers: { authorization: `Bearer ${jwt}` },
        })
      )
        .json()
        .hosts.map((h: { hostVersion: string }) => h.hostVersion);
    const settle = () => new Promise((r) => setTimeout(r, 150));
    try {
      const first = await attach();
      first.send(describeAs('1.0.1'));
      await settle();
      expect(await versions()).toEqual(['1.0.1']);

      const second = await attach();
      second.send(describeAs('1.0.2', { thread_manager: '/home/a/.patch/manager' }));
      await settle();
      expect(await versions()).toEqual(['1.0.2']);

      const surface = new WireTestClient({ url, auth: jwt });
      await surface.connect();
      const greeting = await surface.waitFor('auth.ok');
      expect(greeting.hosts?.[0]?.host?.hostVersion).toBe('1.0.2');
      expect(greeting.hosts?.[0]?.host?.chatFolders).toEqual({
        thread_manager: '/home/a/.patch/manager',
      });
      await surface.close();
      await second.close();
    } finally {
      await built.app.close();
    }
  });
});
