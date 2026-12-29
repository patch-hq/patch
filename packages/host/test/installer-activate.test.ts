// The update path of the installer: the order of its steps, what a failure at each leaves
// behind, and that nothing after the commit can undo a good update.

import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SandboxProvisionError } from '@patch/wire/user-namespaces';
import { EXIT, InstallerError } from '../src/installer/exitCodes.js';
import { runInstaller } from '../src/installer/main.js';
import { ServiceRegistrationError, type ServiceOps } from '../src/installer/service/index.js';
import type { InstallerContext } from '../src/installer/types.js';
import { writeDaemonKey } from '../src/registration.js';
import { emptyRecord, readRecord, updateRecord } from '../src/update/record.js';

let home: string;
let artifact: string;
let patchHome: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'activate-'));
  patchHome = join(home, '.patch');
  artifact = mkdtempSync(join(tmpdir(), 'activate-artifact-'));
  writeFileSync(
    join(artifact, 'build-info.json'),
    JSON.stringify({ version: '2.0.0', gitSha: 'abc', builtAt: 'now', target: 'linux-x64' }),
  );
  writeFileSync(join(artifact, 'host.mjs'), '');
  writeFileSync(join(artifact, 'node'), '#!/bin/sh\n');
  writeFileSync(join(artifact, 'install'), '#!/bin/sh\n');
  mkdirSync(join(artifact, 'skill', 'patch-cli'), { recursive: true });
  writeFileSync(join(artifact, 'skill', 'patch-cli', 'SKILL.md'), '# patch-cli\n');
  mkdirSync(join(artifact, 'bin'), { recursive: true });
  writeFileSync(join(artifact, 'bin', 'patch.js'), '// cli');
  // A registered host already running 1.0.0.
  mkdirSync(join(patchHome, 'versions', '1.0.0'), { recursive: true });
  symlinkSync(join(patchHome, 'versions', '1.0.0'), join(patchHome, 'current'));
  writeDaemonKey(patchHome, 'key');
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(artifact, { recursive: true, force: true });
});

const current = () => readlinkSync(join(patchHome, 'current')).split('/').pop();

function run(
  over: {
    ops?: Partial<ServiceOps>;
    selfCheck?: InstallerContext['selfCheck'];
    env?: NodeJS.ProcessEnv;
    argv?: string[];
    provisionSandbox?: InstallerContext['provisionSandbox'];
  } = {},
) {
  const steps: string[] = [];
  const seen = { err: [] as string[] };
  const ops: ServiceOps = {
    async register() {
      steps.push(`register@${current()}`);
      return { unitPath: '/u', notes: [] };
    },
    async start() {
      steps.push(`start@${current()}`);
    },
    async status() {
      return 'active';
    },
    async runState() {
      return { running: true, pid: 1, detail: 'active' };
    },
    ...over.ops,
  };
  const ctx: InstallerContext = {
    artifactDir: artifact,
    env: { HOME: home, PATH: '/usr/bin:/bin', ...over.env },
    argv: over.argv ?? ['--non-interactive', '--server', 'https://s'],
    io: { out: () => undefined, err: (l) => seen.err.push(l) },
    platform: 'linux',
    arch: 'x64',
    uid: 501,
    serviceOps: ops,
    provisionSandbox: over.provisionSandbox ?? (async () => undefined),
    runStatePollMs: 1,
    selfCheck:
      over.selfCheck ??
      (async () => {
        steps.push(`selfcheck@${current()}`);
      }),
  };
  return runInstaller(ctx).then((res) => ({ res, steps, err: seen.err.join('\n') }));
}

describe('an update', () => {
  it('checks the new build first, flips `current` only after the unit is right, then restarts', async () => {
    const { res, steps } = await run();
    expect(res.code).toBe(EXIT.ok);
    expect(steps).toEqual(['selfcheck@1.0.0', 'register@1.0.0', 'start@2.0.0']);
    expect(current()).toBe('2.0.0');
  });

  it('a build that fails its self-check changes nothing at all', async () => {
    const { res, steps, err } = await run({
      selfCheck: async () => {
        throw new InstallerError(EXIT.selfcheck, 'the new build cannot start: no such module');
      },
    });
    expect(steps).toEqual([]);
    expect(current()).toBe('1.0.0');
    expect(existsSync(join(patchHome, 'versions', '2.0.0'))).toBe(false);
    expect(res.code).toBe(EXIT.selfcheck);
    expect(err).toContain('cannot start');
  });

  it('a unit that cannot be registered leaves `current` alone and does not restart', async () => {
    const { res, steps } = await run({
      ops: {
        async register() {
          throw new ServiceRegistrationError('launchctl bootstrap', 'failed');
        },
      },
    });
    expect(res.code).toBe(EXIT.service);
    expect(current()).toBe('1.0.0');
    expect(steps).toEqual(['selfcheck@1.0.0']);
  });

  it('a restart that fails puts the old build back and restarts onto it', async () => {
    const starts: string[] = [];
    const { res } = await run({
      ops: {
        async start() {
          starts.push(current() as string);
          if (starts.length === 1) throw new Error('systemctl restart failed');
        },
      },
    });
    expect(res.code).toBe(EXIT.service);
    expect(starts).toEqual(['2.0.0', '1.0.0']);
    expect(current()).toBe('1.0.0');
    expect(existsSync(join(patchHome, 'versions', '2.0.0'))).toBe(false);
  });

  it('a service that starts and will not stay up is left for the new build to judge, with its attempt recorded', async () => {
    await updateRecord(
      patchHome,
      () => undefined,
      () => ({
        ...emptyRecord(),
        wanted: '2.0.0',
        attempt: { id: 'a1', from: '1.0.0', to: '2.0.0', startedAt: 1, phase: 'activate' },
      }),
    );
    const { res } = await run({
      env: { PATCH_UPDATE_ATTEMPT: 'a1' },
      ops: {
        async runState() {
          return { running: false, detail: 'activating (auto-restart)' };
        },
      },
    });
    expect(res.code).toBe(EXIT.ok);
    expect(current()).toBe('2.0.0');
    const rec = readRecord(patchHome, () => undefined);
    expect(rec.attempt).toMatchObject({ id: 'a1', from: '1.0.0', to: '2.0.0', starts: 0 });
    expect(rec.outcome).toBeUndefined();
  });

  it('records that it has reached the restart, for a host that is killed there', async () => {
    await updateRecord(
      patchHome,
      () => undefined,
      () => ({
        ...emptyRecord(),
        attempt: { id: 'a1', from: '1.0.0', to: '2.0.0', startedAt: 1, phase: 'activate' },
      }),
    );
    let phase: string | undefined;
    await run({
      env: { PATCH_UPDATE_ATTEMPT: 'a1' },
      ops: {
        async start() {
          phase = readRecord(patchHome, () => undefined).attempt?.phase;
        },
      },
    });
    expect(phase).toBe('restart');
  });
});

describe('the steps after the update has taken', () => {
  it('a task that fails is reported and recorded, and the update still succeeds', async () => {
    mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
    chmodSync(join(home, '.claude', 'skills'), 0o500);
    try {
      const { res, err } = await run();
      expect(res.code).toBe(EXIT.ok);
      expect(current()).toBe('2.0.0');
      expect(err).toContain('skill failed');
      const tasks = readRecord(patchHome, () => undefined).tasks ?? {};
      expect(tasks['skill']?.ok).toBe(false);
      expect(tasks['cli']?.ok).toBe(true);
    } finally {
      chmodSync(join(home, '.claude', 'skills'), 0o700);
    }
  });

  it('on success every task is recorded as having worked', async () => {
    const { err } = await run();
    expect(err).toBe('');
    const tasks = readRecord(patchHome, () => undefined).tasks ?? {};
    expect(Object.values(tasks).every((t) => t.ok)).toBe(true);
    expect(existsSync(join(home, '.claude', 'skills', 'patch-cli', 'SKILL.md'))).toBe(true);
  });

  it('an update provisions both sandboxes, and one it cannot is reported with its commands', async () => {
    const { res, err } = await run({
      provisionSandbox: async (which) => {
        if (which === 'browser') throw new SandboxProvisionError('userns', ['sudo grant-it'], 'no');
      },
    });
    expect(res.code).toBe(EXIT.ok);
    expect(err).toContain('sudo grant-it');
    const tasks = readRecord(patchHome, () => undefined).tasks ?? {};
    expect(tasks['sandbox']?.ok).toBe(true);
    expect(tasks['browser-sandbox']?.ok).toBe(false);
  });

  it('--post-only runs them alone: no check, no unit, no restart', async () => {
    cpSync(artifact, join(patchHome, 'versions', '1.0.0'), { recursive: true });
    mkdirSync(join(patchHome, 'runtime'), { recursive: true });
    writeFileSync(join(patchHome, 'runtime', 'patch-host'), '#!/bin/sh\n');
    const { res, steps } = await run({ argv: ['--post-only'] });
    expect(res.code).toBe(EXIT.ok);
    expect(steps).toEqual([]);
    expect(current()).toBe('1.0.0');
    expect(existsSync(join(home, '.claude', 'skills', 'patch-cli', 'SKILL.md'))).toBe(true);
    expect(readFileSync(join(home, '.local', 'bin', 'patch'), 'utf8')).toContain(
      join(patchHome, 'runtime', 'patch-host'),
    );
  });

  it('--post-only with no installed runtime fails and writes no launcher', async () => {
    cpSync(artifact, join(patchHome, 'versions', '1.0.0'), { recursive: true });
    const { res, err } = await run({ argv: ['--post-only'] });
    expect(res.code).toBe(EXIT.failed);
    expect(err).toContain('runtime');
    expect(existsSync(join(home, '.local', 'bin', 'patch'))).toBe(false);
  });
});
