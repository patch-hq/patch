// A host that connects on a different version from the server
// (src/host-lockstep.ts): staging, and the live hello path sending
// `host.update` to a host that is too old.

import { MIN_SUPPORTED_HOST_VERSION } from '@patch/wire';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintDaemonKey } from '@patch/auth';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { hostStageTarget } from '../src/host-lockstep.js';
import { releaseOnTrial } from '../src/release-trial.js';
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
    url: string;
    frames: string[];
    recheck: () => void;
    close: () => Promise<void>;
  }> {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(90));
    if (settings) writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.setDaemonKey({ hostId: 'daemon-1', publicKey: user.publicKey, issuedAt: 1 });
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
    // As start.ts reads it, from the server's install folder.
    const built = await buildAll({
      logger,
      registry,
      releaseOnTrial: () => releaseOnTrial(dir, VERSION),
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
      url: `http://127.0.0.1:${addr.port}`,
      frames,
      recheck: () => built.wsHub.recheckHostVersions(),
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

  const trial = (release: string) =>
    writeFileSync(join(dir, 'trial-release.json'), JSON.stringify({ release }));
  const passTrial = () => rmSync(join(dir, 'trial-release.json'));
  const settle = () => new Promise((r) => setTimeout(r, 150));

  for (const [which, hostVersion] of [
    ['too old', '0.0.1'],
    ['inside the supported range', MIN_SUPPORTED_HOST_VERSION],
  ] as const) {
    it(`holds a host ${which} while the release is on trial, and offers it once kept`, async () => {
      publish(VERSION);
      writeFileSync(join(downloads, 'release.json'), '{}');
      trial(VERSION);
      const c = await connectHost(hostVersion);
      try {
        c.recheck();
        await settle();
        // Connected, told nothing, and with no manifest to move by if it asks itself.
        expect(c.frames).toEqual([]);
        for (const name of ['release.json', 'release.json.sig', 'host-latest.json']) {
          expect((await fetch(`${c.url}/api/host/${name}`)).status, name).toBe(503);
        }
        passTrial();
        c.recheck();
        await settle();
        expect(c.frames).toEqual(['host.update:daemon-1']);
        expect((await fetch(`${c.url}/api/host/release.json`)).status).toBe(200);
      } finally {
        await c.close();
      }
    });
  }

  it('does not stage a later release while on trial', async () => {
    publish(bumped());
    trial(VERSION);
    const c = await connectHost(VERSION);
    try {
      expect(c.frames).toEqual([]);
    } finally {
      await c.close();
    }
  });

  it('a trial of another release, as left beside a rolled-back server, holds nothing', async () => {
    publish(VERSION);
    trial(bumped());
    const c = await connectHost('0.0.1');
    try {
      expect(c.frames).toEqual(['host.update:daemon-1']);
    } finally {
      await c.close();
    }
  });
});
