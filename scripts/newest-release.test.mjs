import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./newest-release.sh', import.meta.url));

/** What the script prints when GitHub lists these `[tag, title, published, draft]`. */
function newest(...releases) {
  const bin = mkdtempSync(join(tmpdir(), 'patch-newest-'));
  const list = join(bin, 'list');
  const shown = releases.map(([tagName, name, publishedAt, isDraft = false]) => {
    return { tagName, name, publishedAt, isDraft };
  });
  writeFileSync(list, JSON.stringify(shown));
  // The filter is `gh`'s last argument, and jq itself runs it.
  writeFileSync(join(bin, 'gh'), `#!/bin/bash\njq -r "\${@: -1}" "${list}"\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const env = { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r' };
  const run = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env });
  rmSync(bin, { recursive: true });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}

const nine = ['dev-1.1.9', 'Patch 1.1.9', '2026-12-01T09:00:00Z'];
const ten = ['dev-1.1.10', 'Patch 1.1.10', '2026-12-01T10:00:00Z'];

test('the newest release is the highest version, not an older one published later', () => {
  assert.equal(newest(nine, ten), 'dev-1.1.10 1.1.10');
  assert.equal(newest([nine[0], nine[1], '2026-12-02T00:00:00Z'], ten), 'dev-1.1.10 1.1.10');
  assert.equal(newest(), '');
});

test('of one version it is the one whose Mac app landed last, whichever build that app is of', () => {
  const eight = ['dev-1.1.8-mac', 'Patch 1.1.10', '2026-12-01T10:20:00Z'];
  const own = ['dev-1.1.10-mac', 'Patch 1.1.10', '2026-12-01T10:40:00Z'];
  assert.equal(newest(nine, ten, eight), 'dev-1.1.8-mac 1.1.10');
  assert.equal(newest(own, ten, eight), 'dev-1.1.10-mac 1.1.10');
});

test('drafts and stable releases are not it', () => {
  const draft = ['dev-1.1.11', 'Staged 1.1.11', null, true];
  const stable = ['v1.1.12', 'Patch 1.1.12', '2026-12-03T00:00:00Z'];
  assert.equal(newest(draft, stable, ten), 'dev-1.1.10 1.1.10');
});

test('a release that is not a build is not it, however new', () => {
  const installer = ['install-1', 'Server installer', '2026-12-04T00:00:00Z'];
  assert.equal(newest(installer, ten, nine), 'dev-1.1.10 1.1.10');
});
