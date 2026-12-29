// Apple's notary drops a call now and then: one that got no answer is made again, a refusal is not.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { submit } = require('./notarize.cjs');

/** Submits with a stand-in for xcrun that drops the first `drops` calls, then answers `status`. */
function submitting({ drops, status: answer }) {
  const bin = mkdtempSync(path.join(tmpdir(), 'patch-notarize-'));
  const calls = path.join(bin, 'calls');
  writeFileSync(calls, '');
  writeFileSync(
    path.join(bin, 'xcrun'),
    `#!/bin/sh
[ "$2" = submit ] || exit 0
echo submit >> "${calls}"
[ "$(wc -l < "${calls}")" -gt ${drops} ] || exit 1
echo '{"id":"1","status":"${answer}"}'
`,
  );
  writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\n');
  for (const name of ['xcrun', 'sleep']) chmodSync(path.join(bin, name), 0o755);
  const run = spawnSync(
    process.execPath,
    ['-e', 'require(process.argv[1]).submit("/tmp/a.dmg")', path.join(__dirname, 'notarize.cjs')],
    {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        APPLE_API_KEY: 'k',
        APPLE_API_KEY_ID: 'i',
        APPLE_API_ISSUER: 's',
      },
    },
  );
  const made = readFileSync(calls, 'utf8').split('\n').length - 1;
  rmSync(bin, { recursive: true });
  return { status: run.status, error: run.stderr, made };
}

test('a call Apple never answered is made again', () => {
  const { status, error, made } = submitting({ drops: 2, status: 'Accepted' });
  assert.equal(status, 0, error);
  assert.equal(made, 3);
});

test('after three without an answer it fails', () => {
  const { error, made } = submitting({ drops: 9, status: 'Accepted' });
  assert.match(error, /notarytool submit/);
  assert.equal(made, 3);
});

test('a refusal is an answer: it fails at once', () => {
  const { error, made } = submitting({ drops: 0, status: 'Invalid' });
  assert.match(error, /Apple answered "Invalid"/);
  assert.equal(made, 1);
});
