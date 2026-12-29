// The script a new server starts with (packages/server/release/get-server.sh), run against a
// release signed by throwaway keys.
//
// Run: node --test scripts/get-server.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  embeddedKey,
  embeddedStableKey,
  throwawaySigner,
  trusting,
} from './lib/release-fixture.mjs';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const SCRIPT = at('packages/server/release/get-server.sh');

/** Runs it over a stable release that `change` has had its way with. */
async function started(change = () => {}, { stable = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'patch-get-'));
  const assets = join(root, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'install.sh'), 'echo "installing $*"\n');
  writeFileSync(join(assets, 'host.tar.gz'), 'host');
  const sha256 = createHash('sha256').update('host').digest('hex');
  writeFileSync(
    join(assets, 'host-latest-linux-x64.json'),
    JSON.stringify({
      version: '0.1.1',
      artifacts: [{ target: 'linux-x64', file: 'host.tar.gz', sha256 }],
    }),
  );
  const signer = throwawaySigner(root);
  await signer.sign(assets);
  if (stable) signer.promote(assets);
  change(assets);
  const script = trusting(SCRIPT, root, signer.publicKey, signer.stablePublicKey);
  // macOS has only shasum.
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(root, 'bin/sha256sum'), '#!/bin/sh\nexec shasum -a 256 "$@"\n');
  chmodSync(join(root, 'bin/sha256sum'), 0o755);
  const ran = spawnSync('sh', ['-s', '--', '--domain', 'a.example'], {
    input: readFileSync(script, 'utf8').replace(/^LATEST=.*$/m, `LATEST="file://${assets}"`),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` },
  });
  rmSync(root, { recursive: true });
  return ran;
}

test('it runs the installer of a stable release, with the options it was given', async () => {
  const { status, stdout, stderr } = await started();
  assert.equal(status, 0, stderr);
  assert.equal(stdout, 'installing --domain a.example\n');
});

test('whoever can publish a release, but holds no key, cannot choose what runs', async () => {
  const swapped = await started((dir) => writeFileSync(join(dir, 'install.sh'), 'echo mine\n'));
  assert.match(swapped.stderr, /install\.sh is not the file the signed release names/);
  const renamed = await started((dir) => {
    const path = join(dir, 'release.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('0.1.1', '9.9.9'));
  });
  assert.match(renamed.stderr, /not signed as stable/);
  const development = await started(undefined, { stable: false });
  assert.match(development.stderr, /not signed as stable/);
  for (const { status, stdout } of [swapped, renamed, development]) {
    assert.notEqual(status, 0);
    assert.equal(stdout, '');
  }
});

test('it carries the published keys', () => {
  const published = (name) =>
    readFileSync(at(`release/${name}`), 'utf8')
      .split(' ')
      .slice(0, 2)
      .join(' ');
  assert.equal(embeddedKey(SCRIPT), published('patch-release.pub'));
  assert.equal(embeddedStableKey(SCRIPT), published('patch-stable.pub'));
});
