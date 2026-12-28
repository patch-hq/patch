// A script's "am I the entrypoint?" guard has to hold when the script is run through a
// symlink (as /srv/patch is): the inline comparison skips the body silently, so a check
// "passes" by not running. See lib/is-main.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const isMainUrl = new URL('./lib/is-main.mjs', import.meta.url).href;

function withScripts(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-is-main-'));
  try {
    writeFileSync(
      join(dir, 'cli.mjs'),
      `import { isMain } from ${JSON.stringify(isMainUrl)};\nif (isMain(import.meta.url)) console.log('ran');\n`,
    );
    writeFileSync(join(dir, 'importer.mjs'), `import './cli.mjs';\n`);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const run = (file) => execFileSync(process.execPath, [file], { encoding: 'utf8' }).trim();

test('a script run directly is the entrypoint', () => {
  withScripts((dir) => assert.equal(run(join(dir, 'cli.mjs')), 'ran'));
});

test('a script run through a symlink is still the entrypoint', () => {
  withScripts((dir) => {
    symlinkSync(join(dir, 'cli.mjs'), join(dir, 'link.mjs'));
    assert.equal(run(join(dir, 'link.mjs')), 'ran');
  });
});

test('a script that is only imported is not', () => {
  withScripts((dir) => assert.equal(run(join(dir, 'importer.mjs')), ''));
});
