// The server installing the release its channel mirrored (src/self-update.ts).
// systemd is replaced by a `launch` that records what it was asked to run; what
// is under test is when an install starts, what it runs, and what is said when
// it cannot.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFER_ALERT_EVERY_MS,
  RETRY_AFTER_MS,
  createSelfUpdater,
  planSelfUpdate,
} from '../src/self-update.js';
import { builtRelease, releaseSigner, type ReleaseSigner } from './helpers/signed-release.js';

describe('planSelfUpdate', () => {
  const base = { running: '1.1.4', tarballPresent: true, userUnit: true };
  it('does nothing when nothing newer is mirrored', () => {
    expect(planSelfUpdate({ ...base, mirrored: null })).toEqual({ kind: 'current' });
    expect(planSelfUpdate({ ...base, mirrored: '1.1.4' })).toEqual({ kind: 'current' });
    expect(planSelfUpdate({ ...base, mirrored: '1.1.3' })).toEqual({ kind: 'current' });
  });
  it('compares versions numerically, part by part', () => {
    expect(planSelfUpdate({ ...base, running: '1.0.9', mirrored: '1.0.10' }).kind).toBe('install');
    expect(planSelfUpdate({ ...base, running: '1.0.10', mirrored: '1.0.9' }).kind).toBe('current');
    expect(planSelfUpdate({ ...base, running: '1.0.2576', mirrored: '1.1.4' }).kind).toBe(
      'install',
    );
  });
  it('never updates a server whose own version it cannot read', () => {
    expect(planSelfUpdate({ ...base, running: 'dev', mirrored: '1.1.5' })).toEqual({
      kind: 'current',
    });
  });
  it('installs a newer release when it runs as a user unit', () => {
    expect(planSelfUpdate({ ...base, mirrored: '1.1.5' })).toEqual({
      kind: 'install',
      to: '1.1.5',
    });
  });
  it('says why when it cannot install it itself', () => {
    expect(planSelfUpdate({ ...base, mirrored: '1.1.5', userUnit: false }).kind).toBe('manual');
    expect(planSelfUpdate({ ...base, mirrored: '1.1.5', tarballPresent: false }).kind).toBe(
      'manual',
    );
  });
});

describe('createSelfUpdater', () => {
  let home: string;
  let downloads: string;
  const env = { ...process.env };
  let keys: string;
  let signer: ReleaseSigner;
  beforeAll(() => {
    keys = mkdtempSync(join(tmpdir(), 'patch-self-update-keys-'));
    signer = releaseSigner(keys);
  });
  afterAll(() => {
    rmSync(keys, { recursive: true, force: true });
  });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'patch-self-update-'));
    downloads = join(home, 'downloads');
    // A user unit, as the installer writes it, and a systemd invocation.
    mkdirSync(join(home, 'config', 'systemd', 'user'), { recursive: true });
    writeFileSync(join(home, 'config', 'systemd', 'user', 'patch-server.service'), '');
    process.env.XDG_CONFIG_HOME = join(home, 'config');
    process.env.INVOCATION_ID = 'test';
  });
  afterEach(() => {
    process.env = { ...env };
    rmSync(home, { recursive: true, force: true });
  });

  /** A server tarball for `version`, holding an installer. */
  function tarball(version: string): Buffer {
    const src = join(home, 'src', `patch-server-${version}`);
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'install'), '#!/bin/sh\n');
    const out = join(home, 'src', `${version}.tar.gz`);
    execFileSync('tar', ['-czf', out, '-C', join(home, 'src'), `patch-server-${version}`]);
    return readFileSync(out);
  }

  /** The downloads folder as the mirror leaves it for a signed release `version`. */
  async function mirror(version: string, sign: ReleaseSigner = signer) {
    const files = await sign.sign(builtRelease(version, tarball(version)), version);
    mkdirSync(join(downloads, 'server-release'), { recursive: true });
    writeFileSync(
      join(downloads, 'server-release', 'patch-server.tar.gz'),
      files['patch-server.tar.gz']!,
    );
    writeFileSync(join(downloads, 'release.json'), files['release.json']!);
    writeFileSync(join(downloads, 'release.json.sig'), files['release.json.sig']!);
  }

  function updater(
    over: {
      now?: () => number;
      busy?: () => boolean;
    } = {},
  ) {
    const launches: { installer: string; home: string; unit: string }[] = [];
    const logs: string[] = [];
    const errors: string[] = [];
    const check = createSelfUpdater({
      home,
      downloadsDir: downloads,
      running: '1.1.4',
      publicKey: signer.publicKey,
      log: (m) => logs.push(m),
      logError: (m) => errors.push(m),
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
      },
      ...over,
    });
    return { check, launches, logs, errors };
  }

  it('runs the newer release’s own installer against this home, and says where to watch', async () => {
    await mirror('1.1.5');
    const { check, launches, logs } = updater();
    await check();
    expect(launches).toHaveLength(1);
    expect(launches[0]!.installer).toBe(join(home, 'updates', 'patch-server-1.1.5', 'install'));
    expect(launches[0]!.home).toBe(home);
    expect(logs[0]).toContain(`journalctl --user -u ${launches[0]!.unit}`);
  });

  it('waits while a voice call is live, then installs once it ends', async () => {
    await mirror('1.1.5');
    let inCall = true;
    const { check, launches, logs } = updater({ busy: () => inCall });
    await check();
    await check();
    expect(launches).toHaveLength(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('waits for the voice call');
    inCall = false;
    await check();
    expect(launches).toHaveLength(1);
  });

  it('says so loudly, repeatedly, while a call keeps the update waiting, and never installs under it', async () => {
    await mirror('1.1.5');
    let t = 0;
    const { check, launches, errors } = updater({ busy: () => true, now: () => t });
    await check();
    t += DEFER_ALERT_EVERY_MS - 1;
    await check();
    expect(errors).toHaveLength(0);
    t += 1;
    await check();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('FAILING TO PROCEED');
    t += 10 * DEFER_ALERT_EVERY_MS;
    await check();
    expect(errors).toHaveLength(2);
    expect(launches).toHaveLength(0);
  });

  it('does not install a release the installer rolled back, and says so; a newer one installs', async () => {
    await mirror('1.1.5');
    writeFileSync(
      join(home, 'rejected-release.json'),
      JSON.stringify({
        release: '1.1.5',
        reason: 'the app did not mount',
        at: '2026-12-09T16:00:00Z',
      }),
    );
    const { check, launches, errors } = updater();
    await check();
    expect(launches).toHaveLength(0);
    expect(errors.join('\n')).toMatch(/1\.1\.5 is NOT installed.*did not mount/);
    await mirror('1.1.6');
    await check();
    expect(launches).toHaveLength(1);
  });

  it('leaves a current server alone', async () => {
    await mirror('1.1.4');
    const { check, launches, logs } = updater();
    await check();
    expect(launches).toHaveLength(0);
    expect(logs).toHaveLength(0);
  });

  it('tries the same release again only after a pause', async () => {
    await mirror('1.1.5');
    let t = 1_000;
    const { check, launches } = updater({ now: () => t });
    await check();
    await check();
    expect(launches).toHaveLength(1);
    t += RETRY_AFTER_MS;
    await check();
    expect(launches).toHaveLength(2);
  });

  it('a server that is not a user unit is told what to run, once', async () => {
    delete process.env.INVOCATION_ID;
    await mirror('1.1.5');
    const { check, launches, logs } = updater();
    await check();
    await check();
    expect(launches).toHaveLength(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/1\.1\.5 is mirrored but not installed.*install --home/);
  });

  it('a launch that fails is logged loudly, not thrown', async () => {
    await mirror('1.1.5');
    const errors: string[] = [];
    const check = createSelfUpdater({
      home,
      downloadsDir: downloads,
      running: '1.1.4',
      publicKey: signer.publicKey,
      log: () => undefined,
      logError: (m) => errors.push(m),
      launch: async () => {
        throw new Error('systemd-run: not found');
      },
    });
    await expect(check()).resolves.toBeUndefined();
    expect(errors[0]).toMatch(/self-update FAILED.*systemd-run: not found/);
  });

  describe('installs only what the release key signed', () => {
    it('a tarball that is not the one the signed release names is not unpacked, and it says why', async () => {
      await mirror('1.1.5');
      writeFileSync(join(downloads, 'server-release', 'patch-server.tar.gz'), tarball('6.6.6'));
      const { check, launches, errors } = updater();
      await check();
      expect(launches).toHaveLength(0);
      expect(errors[0]).toMatch(
        /self-update FAILED to start installing 1\.1\.5: patch-server\.tar\.gz does not match release 1\.1\.5/,
      );
      expect(existsSync(join(home, 'updates'))).toBe(false);
    });

    it('a tarball left in the folder with no signed release beside it is never installed, whatever the mirror record says', async () => {
      mkdirSync(join(downloads, 'server-release'), { recursive: true });
      writeFileSync(join(downloads, 'server-release', 'patch-server.tar.gz'), tarball('1.1.5'));
      writeFileSync(
        join(downloads, 'server-release', 'patch-server.tar.gz.sha256'),
        'the checksum beside it is not read',
      );
      writeFileSync(
        join(downloads, 'release-mirror.json'),
        JSON.stringify({ tag: 'dev-1.1.5', version: '1.1.5', mirroredAt: '2026-10-16T00:00:00Z' }),
      );
      const { check, launches, logs } = updater();
      await check();
      expect(launches).toHaveLength(0);
      expect(logs).toHaveLength(0);
    });

    it('a release in the folder signed with another key is refused out loud', async () => {
      await mirror('1.1.5', releaseSigner(mkdtempSync(join(keys, 'other-'))));
      const { check, launches } = updater();
      await expect(check()).rejects.toThrow(/not signed by the Patch release key/);
      expect(launches).toHaveLength(0);
    });

    it('a signed release older than the one running is not installed', async () => {
      await mirror('1.1.3');
      const { check, launches } = updater();
      await check();
      expect(launches).toHaveLength(0);
    });
  });
});
