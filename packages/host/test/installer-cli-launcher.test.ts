// The `patch` launcher must never be written with a runtime that is not there:
// `exec ""` made every `patch` command fail until a later update rewrote it.

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cliTask } from '../src/installer/post/cli.js';
import type { PostContext } from '../src/installer/post/types.js';

let home: string;
let installDir: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cli-launcher-'));
  installDir = join(home, '.patch', 'versions', '1.0.0');
  mkdirSync(join(installDir, 'bin'), { recursive: true });
  writeFileSync(join(installDir, 'bin', 'patch.js'), '// cli');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const ctx = (stableNode: string): PostContext => ({
  io: { out: () => undefined },
  home,
  patchHome: join(home, '.patch'),
  platform: 'linux',
  env: { PATH: '/usr/bin' },
  installDir,
  stableNode,
  previousDir: undefined,
});
const launcher = () => join(home, '.local', 'bin', 'patch');

describe('the patch launcher', () => {
  it('is written with the runtime it was given', async () => {
    const node = join(home, 'patch-host');
    writeFileSync(node, '#!/bin/sh\n');
    chmodSync(node, 0o755);
    await cliTask.run(ctx(node));
    expect(readFileSync(launcher(), 'utf8')).toContain(`exec ${JSON.stringify(node)} `);
  });

  it('is not written when the runtime path is empty, and an existing launcher is left alone', async () => {
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(launcher(), '#!/bin/sh\nexec "/good/node" "/good/patch.js" "$@"\n');
    await expect(cliTask.run(ctx(''))).rejects.toThrow(/runtime is not known/);
    expect(readFileSync(launcher(), 'utf8')).toContain('/good/node');
  });

  it('is not written when the runtime does not exist', async () => {
    const missing = join(home, 'nowhere', 'patch-host');
    await expect(cliTask.run(ctx(missing))).rejects.toThrow(/missing at/);
    expect(() => readFileSync(launcher(), 'utf8')).toThrow();
  });
});
