// A host running the previous release updates by running this build's installer exactly as
// its own self-update always has: the same arguments, no attempt id in the environment, and success judged by `current` naming the new version.
// If any of that stops working, hosts already in the field cannot update into this installer.

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runInstaller } from '../src/installer/main.js';
import type { ServiceDefinition } from '../src/installer/service/index.js';
import type { InstallerContext } from '../src/installer/types.js';
import { writeDaemonKey } from '../src/registration.js';

let home: string;
let artifact: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'contract-'));
  artifact = mkdtempSync(join(tmpdir(), 'contract-artifact-'));
  writeFileSync(
    join(artifact, 'build-info.json'),
    JSON.stringify({ version: '2.0.0', gitSha: 'abc', builtAt: 'now', target: 'linux-x64' }),
  );
  for (const f of ['host.mjs', 'node', 'install']) writeFileSync(join(artifact, f), '#!/bin/sh\n');
  mkdirSync(join(artifact, 'bin'));
  writeFileSync(join(artifact, 'bin', 'patch.js'), '');
  mkdirSync(join(artifact, 'skill', 'patch-cli'), { recursive: true });
  writeFileSync(join(artifact, 'skill', 'patch-cli', 'SKILL.md'), '#');
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(artifact, { recursive: true, force: true });
});

it('the previous release’s update runs this installer to completion and completes', async () => {
  const patchHome = join(home, '.patch');
  // What the previous release left: a kept version with its installer, a current link, a
  // registered host, and the machine settings it carries.
  mkdirSync(join(patchHome, 'versions', '1.0.0'), { recursive: true });
  writeFileSync(join(patchHome, 'versions', '1.0.0', 'install'), '#!/bin/sh\n');
  symlinkSync(join(patchHome, 'versions', '1.0.0'), join(patchHome, 'current'));
  writeDaemonKey(patchHome, 'key');
  writeFileSync(
    join(patchHome, 'machine.json'),
    JSON.stringify({ serverUrl: 'https://s', internalToken: 'tok', hostName: 'h' }),
  );

  const defs: ServiceDefinition[] = [];
  const ctx: InstallerContext = {
    artifactDir: artifact,
    env: { HOME: home, PATH: '/usr/bin:/bin' },
    argv: ['--non-interactive', '--server', 'https://s'],
    io: { out: () => undefined, err: () => undefined },
    platform: 'linux',
    arch: 'x64',
    uid: 501,
    serviceOps: {
      async register(def) {
        defs.push(def);
        return { unitPath: '/u', notes: [] };
      },
      async start() {},
      async status() {
        return 'active';
      },
      async runState() {
        return { running: true, pid: 1, detail: 'active' };
      },
    },
    provisionSandbox: async () => undefined,
    selfCheck: async () => undefined,
    runStatePollMs: 1,
  };

  expect((await runInstaller(ctx)).code).toBe(0);

  // The old host's success test.
  expect(basename(readlinkSync(join(patchHome, 'current')))).toBe('2.0.0');
  // The settings it carried are still the host's; the secret an older release stored is dropped.
  expect(defs[0]?.secretEnv).not.toHaveProperty('PATCH_INTERNAL_TOKEN');
  expect(readFileSync(join(patchHome, 'machine.json'), 'utf8')).not.toContain('tok');
  expect(defs[0]?.env['PATCH_SERVER_URL']).toBe('https://s');
});
