// A host that connects on a different version from the server
// (src/host-lockstep.ts): staging, and the live hello path sending
// `host.update` to a host that is too old.

import { MIN_SUPPORTED_HOST_VERSION, type WireEvent } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintDaemonKey, mintSurfaceCredential } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { hostStageTarget } from '../src/host-lockstep.js';
import { UpdateControl } from '../src/update-control.js';
import { VERSION } from '../src/version.js';

describe('hostStageTarget', () => {
  it('stages a published build newer than both the server and the host', () => {
    expect(
      hostStageTarget({
        serverVersion: '0.1.10',
        hostVersion: '0.1.10',
        publishedVersion: '0.1.11',
      }),
    ).toBe('0.1.11');
  });

  it('stages nothing when the published build is the server version or older', () => {
    for (const published of ['0.1.10', '0.1.9']) {
      expect(
        hostStageTarget({
          serverVersion: '0.1.10',
          hostVersion: '0.1.10',
          publishedVersion: published,
        }),
      ).toBeNull();
    }
  });

  it('stages nothing for a host already on the published build, or an unparseable version', () => {
    expect(
      hostStageTarget({
        serverVersion: '0.1.10',
        hostVersion: '0.1.11',
        publishedVersion: '0.1.11',
      }),
    ).toBeNull();
    expect(
      hostStageTarget({ serverVersion: 'dev', hostVersion: '0.1.10', publishedVersion: '0.1.11' }),
    ).toBeNull();
    expect(
      hostStageTarget({ serverVersion: '0.1.10', hostVersion: '0.1.10', publishedVersion: null }),
    ).toBeNull();
  });
});

describe('host hello brings a stale host in step', () => {
  let dir: string;
  let downloads: string;
  let savedDownloads: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-lockstep-'));
    downloads = mkdtempSync(join(tmpdir(), 'patch-lockstep-dl-'));
    savedDownloads = process.env.PATCH_DOWNLOADS_DIR;
    process.env.PATCH_DOWNLOADS_DIR = downloads;
  });
  afterEach(() => {
    if (savedDownloads === undefined) delete process.env.PATCH_DOWNLOADS_DIR;
    else process.env.PATCH_DOWNLOADS_DIR = savedDownloads;
    rmSync(dir, { recursive: true, force: true });
    rmSync(downloads, { recursive: true, force: true });
  });

  function publish(version: string, targets: string[] = ['linux-x64', 'darwin-arm64']): void {
    writeFileSync(
      join(downloads, 'host-latest.json'),
      JSON.stringify({
        version,
        gitSha: 'abc',
        builtAt: 'x',
        signingPublicKey: 'k',
        artifacts: targets.map((target) => ({ target })),
      }),
    );
  }

  async function connectHost(
    clientVersion: string,
    settings?: Record<string, unknown>,
    logLines?: string[],
  ): Promise<{
    frames: string[];
    recheck: () => void;
    /** The host's own report, as it sends after connecting. */
    report: (over?: Record<string, unknown>) => Promise<void>;
    updateEverything: () => Promise<number>;
    close: () => Promise<void>;
  }> {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(90));
    if (settings) writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
    registry.upsertSurface({ surfaceId: 'srf-1', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const logger = logLines
      ? {
          level: 'info',
          stream: new Writable({
            write(chunk, _enc, cb) {
              logLines.push(String(chunk));
              cb();
            },
          }),
        }
      : false;
    const built = await buildAll({
      logger,
      registry,
      updateControl: new UpdateControl({ dataDir: dir }),
    });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = built.app.server.address() as AddressInfo;
    const daemonKey = await mintDaemonKey({
      userPrivateKey: user.privateKey,
      hostId: 'daemon-1',
      label: 'mac',
    });
    const daemon = new WireTestClient({
      url: `ws://127.0.0.1:${addr.port}/ws`,
      clientType: 'host',
      clientVersion,
      auth: daemonKey,
    });
    const frames: string[] = [];
    daemon.on('host.update', (ev) => frames.push(`host.update:${ev.hostId}`));
    daemon.on('host.stage', (ev) => frames.push(`host.stage:${ev.hostId}:${ev.version}`));
    await daemon.connect();
    await daemon.waitFor('auth.ok');
    // host.update, when sent, follows auth.ok on the same socket immediately.
    await new Promise((r) => setTimeout(r, 150));
    return {
      frames,
      recheck: () => built.wsHub.recheckHostVersions(),
      report: async (over = {}) => {
        daemon.send({
          type: 'host.host',
          hostId: 'daemon-1',
          hostName: 'mac',
          platform: 'darwin',
          arch: 'arm64',
          hostVersion: clientVersion,
          updateAvailable: true,
          voiceLocal: { whisper: false, parakeet: false, kokoro: false },
          voiceCatalog: {},
          autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
          permissionModeDefault: 'auto',
          backends: [],
          components: [],
          harnessMemoryEnabled: true,
          claudeMcp: [],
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
          ...over,
        } as WireEvent);
        await new Promise((r) => setTimeout(r, 100));
      },
      updateEverything: async () => {
        const jwt = await mintSurfaceCredential({
          userPrivateKey: user.privateKey,
          surfaceId: 'srf-1',
          surfaceKind: 'web',
          label: 'web',
        });
        const res = await built.app.inject({
          method: 'POST',
          url: '/api/update-all',
          headers: { authorization: `Bearer ${jwt}` },
        });
        await new Promise((r) => setTimeout(r, 100));
        return res.statusCode;
      },
      close: async () => {
        await daemon.close();
        await built.app.close();
      },
    };
  }

  it('sends host.update to a host behind the server when the server version is published', async () => {
    publish(VERSION);
    const c = await connectHost('0.0.1');
    try {
      expect(c.frames).toEqual(['host.update:daemon-1']);
    } finally {
      await c.close();
    }
  });

  it('logs a host outside the supported range as handled, never as an error', async () => {
    publish(VERSION);
    const lines: string[] = [];
    const c = await connectHost('0.0.1', undefined, lines);
    try {
      const records = lines
        .flatMap((l) => l.split('\n'))
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      const told = records.find((r) => /telling it to update/.test(r.msg));
      expect(told).toMatchObject({
        level: 30,
        verdict: { state: 'too_old', remedy: 'update_host' },
      });
      expect(records.filter((r) => r.level >= 50)).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('leaves a host inside the supported range to update itself when idle', async () => {
    publish(VERSION);
    const c = await connectHost(MIN_SUPPORTED_HOST_VERSION);
    try {
      expect(c.frames).toEqual([]);
      c.recheck();
      await new Promise((r) => setTimeout(r, 100));
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('sends nothing to a behind host when auto-update is off', async () => {
    publish(VERSION);
    const c = await connectHost('0.0.1', { autoUpdateHosts: false });
    try {
      expect(c.frames).toEqual([]);
      c.recheck();
      await new Promise((r) => setTimeout(r, 100));
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('Update everything tells a host that is behind, whatever the switch says, until it fails or is asked again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    publish(VERSION);
    const c = await connectHost(MIN_SUPPORTED_HOST_VERSION, { autoUpdateHosts: false });
    const nextCheck = async (): Promise<void> => {
      vi.advanceTimersByTime(30_000);
      await new Promise((r) => setTimeout(r, 100));
    };
    try {
      await c.report();
      await nextCheck();
      expect(c.frames).toEqual([]);
      expect(await c.updateEverything()).toBe(202);
      expect(c.frames).toHaveLength(1);
      await nextCheck();
      expect(c.frames).toHaveLength(2);
      await c.report({ updateRefused: 'Update failed: it never became ready' });
      await nextCheck();
      await nextCheck();
      expect(c.frames).toHaveLength(2);
      await c.updateEverything();
      expect(c.frames).toHaveLength(3);
      expect(new Set(c.frames)).toEqual(new Set(['host.update:daemon-1']));
    } finally {
      vi.useRealTimers();
      await c.close();
    }
  });

  it('Update everything leaves the hosts until the server has the newest release', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    publish(VERSION);
    writeFileSync(
      join(downloads, 'release-available.json'),
      JSON.stringify({ tag: 'dev-999.0.0', version: '999.0.0', seenAt: '2026-12-24T00:00:00Z' }),
    );
    const c = await connectHost(MIN_SUPPORTED_HOST_VERSION, { autoUpdateHosts: false });
    try {
      await c.report();
      expect(await c.updateEverything()).toBe(202);
      vi.advanceTimersByTime(30_000);
      await new Promise((r) => setTimeout(r, 100));
      expect(c.frames.filter((f) => f.startsWith('host.update'))).toEqual([]);
    } finally {
      vi.useRealTimers();
      await c.close();
    }
  });

  it('sends nothing to a host already on the server version', async () => {
    publish(VERSION);
    const c = await connectHost(VERSION);
    try {
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('does not send a stale host to a published build that is not the server version', async () => {
    publish('0.0.2');
    const c = await connectHost('0.0.1');
    try {
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('updates a host that connected before its build was published, once it is', async () => {
    // A deploy restarts the server first and publishes the host last, so the
    // hosts reconnect while the manifest still names the old build.
    publish('0.0.2');
    const c = await connectHost('0.0.1');
    try {
      expect(c.frames).toEqual([]);
      c.recheck();
      publish(VERSION);
      c.recheck();
      await new Promise((r) => setTimeout(r, 150));
      expect(c.frames).toEqual(['host.update:daemon-1']);
      // Unchanged manifest: nothing is re-sent.
      c.recheck();
      await new Promise((r) => setTimeout(r, 150));
      expect(c.frames).toEqual(['host.update:daemon-1']);
    } finally {
      await c.close();
    }
  });

  it('tells a host again when the rest of the platforms land at the same version', async () => {
    // 2026-09-30, 0.1.1312: linux-x64 published at 17:05:18, darwin-arm64 at
    // 17:05:57. The Mac was told to update in between, refused (no darwin
    // artifact yet) and was never told again.
    publish('0.0.2');
    const c = await connectHost('0.0.1');
    try {
      c.recheck();
      publish(VERSION, ['linux-x64']);
      c.recheck();
      publish(VERSION, ['linux-x64', 'darwin-arm64']);
      c.recheck();
      await new Promise((r) => setTimeout(r, 150));
      expect(c.frames).toEqual(['host.update:daemon-1', 'host.update:daemon-1']);
    } finally {
      await c.close();
    }
  });

  function bumped(): string {
    const [a, b, c] = VERSION.split('.');
    return `${a}.${b}.${Number(c) + 1}`;
  }

  it('tells a host in step to stage a release mirrored ahead of the server', async () => {
    publish(VERSION);
    const c = await connectHost(VERSION);
    try {
      expect(c.frames).toEqual([]);
      const next = bumped();
      publish(next);
      c.recheck();
      await new Promise((r) => setTimeout(r, 150));
      expect(c.frames).toEqual([`host.stage:daemon-1:${next}`]);
    } finally {
      await c.close();
    }
  });

  it('tells a host that connects while a release waits to stage it', async () => {
    const next = bumped();
    publish(next);
    const c = await connectHost(VERSION);
    try {
      expect(c.frames).toEqual([`host.stage:daemon-1:${next}`]);
    } finally {
      await c.close();
    }
  });

  it('does not stage when auto-update is off', async () => {
    publish(bumped());
    const c = await connectHost(VERSION, { autoUpdateHosts: false });
    try {
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });
});
