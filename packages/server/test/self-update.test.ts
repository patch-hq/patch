// The server installing the release its channel mirrored (src/self-update.ts).
// systemd is replaced by a `launch` that records what it was asked to run; what
// is under test is when an install starts, what it runs, and what is said when
// it cannot.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import {
  DEFER_ALERT_EVERY_MS,
  createSelfUpdater,
  isNewer,
  planSelfUpdate,
} from '../src/self-update.js';
import { UpdateControl } from '../src/update-control.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('isNewer', () => {
  it('compares releases numerically, part by part', () => {
    expect(isNewer('1.1.4', '1.0.2576')).toBe(true);
    expect(isNewer('1.0.10', '1.0.9')).toBe(true);
    expect(isNewer('1.0.9', '1.0.10')).toBe(false);
    expect(isNewer('1.1.4', '1.1.4')).toBe(false);
  });
  it('never calls something it cannot read newer', () => {
    expect(isNewer('dev', '1.0.0')).toBe(false);
    expect(isNewer('1.1.4', 'dev')).toBe(false);
  });
});

describe('planSelfUpdate', () => {
  const base = { running: '1.1.4', tarballPresent: true, userUnit: true };
  it('does nothing when nothing newer is mirrored', () => {
    expect(planSelfUpdate({ ...base, mirrored: null })).toEqual({ kind: 'current' });
    expect(planSelfUpdate({ ...base, mirrored: '1.1.4' })).toEqual({ kind: 'current' });
    expect(planSelfUpdate({ ...base, mirrored: '1.1.3' })).toEqual({ kind: 'current' });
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
    for (const key of ['XDG_CONFIG_HOME', 'INVOCATION_ID', 'PATH']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    rmSync(home, { recursive: true, force: true });
  });

  /** A mirrored release `version`, its server tarball holding an installer. */
  function mirror(version: string, built = version) {
    const src = join(home, 'src', `patch-server-${version}`);
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'install'), '#!/bin/sh\n');
    writeFileSync(join(src, 'build-info.json'), JSON.stringify({ version: built }));
    mkdirSync(join(downloads, 'server-release'), { recursive: true });
    const tarball = join(downloads, 'server-release', 'patch-server.tar.gz');
    execFileSync('tar', ['-czf', tarball, '-C', join(home, 'src'), `patch-server-${version}`]);
    writeFileSync(
      `${tarball}.sha256`,
      `${createHash('sha256').update(readFileSync(tarball)).digest('hex')}  patch-server.tar.gz\n`,
    );
    writeFileSync(
      join(downloads, 'release-mirror.json'),
      JSON.stringify({ tag: `dev-${version}`, version, mirroredAt: '2026-10-16T00:00:00Z' }),
    );
  }

  function updater(
    over: {
      now?: () => number;
      busy?: () => boolean;
      control?: UpdateControl;
      launch?: (installer: string, home: string, unit: string) => Promise<void>;
    } = {},
  ) {
    const launches: { installer: string; home: string; unit: string }[] = [];
    const logs: string[] = [];
    const errors: string[] = [];
    const control = over.control ?? new UpdateControl({ dataDir: null });
    const check = createSelfUpdater({
      home,
      downloadsDir: downloads,
      running: '1.1.4',
      control,
      log: (m) => logs.push(m),
      logError: (m) => errors.push(m),
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
      },
      ...over,
    });
    return { check, launches, logs, errors, control };
  }

  it('runs the newer release’s own installer against this home, and says where to watch', async () => {
    mirror('1.1.5');
    const { check, launches, logs } = updater();
    await check();
    expect(launches).toHaveLength(1);
    expect(launches[0]!.installer).toBe(join(home, 'updates', 'patch-server-1.1.5', 'install'));
    expect(launches[0]!.home).toBe(home);
    expect(logs[0]).toContain(join(home, 'logs', 'update.log'));
  });

  it('waits while a voice call is live, then installs once it ends', async () => {
    mirror('1.1.5');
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
    mirror('1.1.5');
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

  it('leaves a current server alone', async () => {
    mirror('1.1.4');
    const { check, launches, logs } = updater();
    await check();
    expect(launches).toHaveLength(0);
    expect(logs).toHaveLength(0);
  });

  const fails = async () => {
    throw new Error(
      'release 1.1.5 cannot run here, so nothing was changed: database is at schema 9',
    );
  };

  it('a release that fails is recorded with why, and not tried again on its own', async () => {
    mirror('1.1.5');
    const { check, errors, control } = updater({ launch: fails });
    await check();
    await check();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/1\.1\.5 is not running.*database is at schema 9/);
    expect(control.failedRelease()).toMatchObject({
      version: '1.1.5',
      reason: expect.stringContaining('database is at schema 9'),
    });
  });

  it('is tried again when a newer release arrives, and the old failure is gone', async () => {
    mirror('1.1.5');
    const { check, launches, control } = updater({ launch: fails });
    await check();
    mirror('1.1.6');
    await check();
    expect(control.failedRelease()?.version).toBe('1.1.6');
    expect(launches).toHaveLength(0);
  });

  it('is tried again when someone presses Update everything', async () => {
    mirror('1.1.5');
    let fail = true;
    const { check, launches, control } = updater({
      launch: async (installer, h, unit) => {
        if (fail) await fails();
        launches.push({ installer, home: h, unit });
      },
    });
    await check();
    expect(launches).toHaveLength(0);
    fail = false;
    control.requestUpdateAll();
    expect(control.failedRelease()).toBeNull();
    await check();
    expect(launches).toHaveLength(1);
  });

  it('a failure ends the update-everything request that led to it', async () => {
    mirror('1.1.5');
    const control = new UpdateControl({ dataDir: home });
    control.requestUpdateAll();
    expect(control.updateAllPending()).toBe(true);
    control.failRelease({ version: '1.1.5', reason: 'no', at: '2026-12-23T00:00:00Z' });
    expect(control.updateAllPending()).toBe(false);
  });

  /** What `current` names, as the installer leaves it. */
  function current(version: string) {
    mkdirSync(join(home, 'current'), { recursive: true });
    writeFileSync(join(home, 'current', 'build-info.json'), JSON.stringify({ version }));
  }

  it('a launch that fails with current still on the running release was refused before the switch', async () => {
    mirror('1.1.5');
    current('1.1.4');
    const { check, errors, control } = updater({ launch: fails });
    await check();
    expect(control.failedRelease()?.version).toBe('1.1.5');
    expect(errors).toHaveLength(1);
  });

  it('a launch that fails with current on the new release is the restart: nothing is recorded', async () => {
    mirror('1.1.5');
    const { check, errors, control } = updater({
      launch: async () => {
        current('1.1.5');
        throw new Error('Command failed: systemd-run (killed by SIGTERM)');
      },
    });
    await check();
    expect(control.failedRelease()).toBeNull();
    expect(errors).toEqual([]);
  });

  it('a check that runs with current already on the new release: the restart never happened, and it is not installed again', async () => {
    mirror('1.1.5');
    const { check, errors, launches, control } = updater({
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
        current('1.1.5');
        throw new Error('Command failed: systemd-run (killed by SIGTERM)');
      },
    });
    await check();
    await check();
    expect(control.failedRelease()).toMatchObject({
      version: '1.1.5',
      reason: 'installed, but the server could not be restarted',
    });
    expect(errors).toHaveLength(1);
    await check();
    expect(launches).toHaveLength(1);
  });

  it('a person asking again repairs an install that was never restarted: one new launch, and automatic checks launch none', async () => {
    mirror('1.1.5');
    const control = new UpdateControl({ dataDir: home });
    const { check, launches } = updater({
      control,
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
        current('1.1.5');
        throw new Error('Command failed: systemd-run (killed by SIGTERM)');
      },
    });
    await check();
    await check();
    expect(control.failedRelease()?.reason).toMatch('could not be restarted');
    await check();
    await check();
    expect(launches).toHaveLength(1);

    control.requestUpdateAll();
    expect(control.failedRelease()).toBeNull();
    await check();
    expect(launches).toHaveLength(2);
    await check();
    expect(control.failedRelease()?.reason).toMatch('could not be restarted');
    await check();
    await check();
    expect(launches).toHaveLength(2);
  });

  it('a request made during a call is used up by the launch after it, not by the checks that wait', async () => {
    mirror('1.1.5');
    const control = new UpdateControl({ dataDir: home });
    let inCall = false;
    const { check, launches } = updater({
      control,
      busy: () => inCall,
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
        current('1.1.5');
        throw new Error('Command failed: systemd-run (killed by SIGTERM)');
      },
    });
    await check();
    await check();
    expect(control.failedRelease()?.reason).toMatch('could not be restarted');
    expect(launches).toHaveLength(1);

    inCall = true;
    control.requestUpdateAll();
    await check();
    await check();
    expect(launches).toHaveLength(1);
    expect(control.failedRelease()).toBeNull();

    inCall = false;
    await check();
    expect(launches).toHaveLength(2);
    await check();
    await check();
    expect(launches).toHaveLength(2);
  });

  it('whatever failed, the reason is one short line without control characters', async () => {
    mirror('1.1.5');
    const { check, control } = updater({
      launch: async () => {
        throw new Error(
          `Command failed: systemd-run --setenv=PATH=${'/bin:'.repeat(400)}\u001b[31m\nmore`,
        );
      },
    });
    await check();
    const reason = control.failedRelease()?.reason ?? '';
    expect(reason).toHaveLength(300);
    expect(reason).not.toMatch(/\p{Cc}/u);
  });

  it('an installer that finishes without this server being restarted is reported on the next check', async () => {
    mirror('1.1.5');
    const { check, launches, control } = updater({
      launch: async (installer, h, unit) => {
        launches.push({ installer, home: h, unit });
        current('1.1.5');
      },
    });
    await check();
    expect(control.failedRelease()).toBeNull();
    await check();
    expect(control.failedRelease()?.reason).toBe(
      'installed, but the server could not be restarted',
    );
    expect(launches).toHaveLength(1);
  });

  it('a server that is not a user unit is told what to run, once', async () => {
    delete process.env.INVOCATION_ID;
    mirror('1.1.5');
    const { check, launches, logs } = updater();
    await check();
    await check();
    expect(launches).toHaveLength(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/1\.1\.5 is mirrored but not installed.*mktemp -d.*install --home/);
  });

  it('a launch that fails is logged loudly, not thrown', async () => {
    mirror('1.1.5');
    const { check, errors } = updater({
      launch: async () => {
        throw new Error('systemd-run: not found');
      },
    });
    await expect(check()).resolves.toBeUndefined();
    expect(errors[0]).toMatch(/self-update FAILED.*systemd-run: not found/);
  });

  it('does not unpack a tarball that does not match its checksum, and runs nothing', async () => {
    mirror('1.1.5');
    writeFileSync(
      join(downloads, 'server-release', 'patch-server.tar.gz.sha256'),
      `${'0'.repeat(64)}  x\n`,
    );
    const { check, launches, control } = updater();
    await check();
    expect(launches).toHaveLength(0);
    expect(control.failedRelease()?.reason).toMatch('does not match its published checksum');
  });

  it('does not run a release that is not the one mirrored', async () => {
    mirror('1.1.5', '1.1.3');
    const { check, launches, control } = updater();
    await check();
    expect(launches).toHaveLength(0);
    expect(control.failedRelease()?.reason).toMatch('1.1.3, not 1.1.5');
  });

  describe('through systemd-run --wait', () => {
    /** A systemd-run that runs no installer: it writes `output` where the unit's output was asked to go, then exits `code`. */
    function fakeSystemdRun(output: string, code: number) {
      const bin = join(home, 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        join(bin, 'systemd-run'),
        String.raw`#!/bin/sh
for a in "$@"; do case "$a" in --property=StandardOutput=append:*) log="${'$'}{a#*append:}";; esac; done
echo "$*" > "${'$'}{log%/*}/args"
printf '%s\n' '${output}' >> "$log"
exit ${code}
`,
      );
      chmodSync(join(bin, 'systemd-run'), 0o755);
      process.env.PATH = `${bin}:${env.PATH}`;
    }

    it('the installer’s own reason, and only this run’s, reaches the failure', async () => {
      mirror('1.1.5');
      mkdirSync(join(home, 'logs'), { recursive: true });
      writeFileSync(
        join(home, 'logs', 'update.log'),
        'install: an older run said something else\n',
      );
      fakeSystemdRun(
        'install: release 1.1.5 cannot run here, so nothing was changed: database is at schema 9',
        1,
      );
      const control = new UpdateControl({ dataDir: null });
      const check = createSelfUpdater({
        home,
        downloadsDir: downloads,
        running: '1.1.4',
        control,
        log: () => undefined,
        logError: () => undefined,
      });
      await check();
      expect(control.failedRelease()?.reason).toBe(
        'release 1.1.5 cannot run here, so nothing was changed: database is at schema 9',
      );
      expect(readFileSync(join(home, 'logs', 'update.log'), 'utf8')).toContain('an older run');
      expect(readFileSync(join(home, 'logs', 'args'), 'utf8')).toMatch(
        /--wait --collect .*--property=RuntimeMaxSec=/,
      );
    });

    it('what reaches Updates is one line, without control characters, and capped', async () => {
      mirror('1.1.5');
      mkdirSync(join(home, 'logs'), { recursive: true });
      fakeSystemdRun(`install: \u001b[31m${'x'.repeat(500)}`, 1);
      const control = new UpdateControl({ dataDir: null });
      await createSelfUpdater({
        home,
        downloadsDir: downloads,
        running: '1.1.4',
        control,
        log: () => undefined,
        logError: () => undefined,
      })();
      const reason = control.failedRelease()?.reason ?? '';
      expect(reason).toHaveLength(300);
      expect(reason).not.toMatch(/\u001b/);
    });

    it('an earlier run’s reason is never taken for this one', async () => {
      mirror('1.1.5');
      mkdirSync(join(home, 'logs'), { recursive: true });
      writeFileSync(join(home, 'logs', 'update.log'), 'install: an older run refused it\n');
      fakeSystemdRun('tar: a line of no use', 1);
      const control = new UpdateControl({ dataDir: null });
      await createSelfUpdater({
        home,
        downloadsDir: downloads,
        running: '1.1.4',
        control,
        log: () => undefined,
        logError: () => undefined,
      })();
      expect(control.failedRelease()?.reason).toMatch('gave no reason');
    });

    it('a systemd-run that fails before the installer says why in its own words', async () => {
      mirror('1.1.5');
      fakeSystemdRun('', 1);
      writeFileSync(
        join(home, 'bin', 'systemd-run'),
        '#!/bin/sh\necho "Failed to connect to bus" >&2\nexit 1\n',
      );
      const control = new UpdateControl({ dataDir: null });
      await createSelfUpdater({
        home,
        downloadsDir: downloads,
        running: '1.1.4',
        control,
        log: () => undefined,
        logError: () => undefined,
      })();
      expect(control.failedRelease()?.reason).toBe(
        'systemd-run could not run the installer: Failed to connect to bus',
      );
    });
  });
});

describe('/api/version and the failed release', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-update-failed-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reports it with its reason, and Update everything clears it', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(15));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-uf', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-uf',
      surfaceKind: 'web',
      label: 'web',
    });
    const auth = { authorization: `Bearer ${jwt}` };
    const updateControl = new UpdateControl({ dataDir: dir });
    const { app } = await buildAll({
      dataDir: dir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
      updateControl,
    });
    const release = async () =>
      (await app.inject({ method: 'GET', url: '/api/version', headers: auth })).json().release;

    expect((await release()).failed).toBeUndefined();
    updateControl.failRelease({
      version: '1.1.5',
      reason: 'database is at schema 9',
      at: '2026-12-23T10:00:00.000Z',
    });
    expect((await release()).failed).toEqual({
      version: '1.1.5',
      reason: 'database is at schema 9',
      at: '2026-12-23T10:00:00.000Z',
    });
    await app.inject({ method: 'POST', url: '/api/update-all', headers: auth });
    expect((await release()).failed).toBeUndefined();
  });
});
