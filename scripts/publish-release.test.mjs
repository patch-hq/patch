import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./publish-release.sh', import.meta.url));

// GitHub's side: its releases and their files. A call whose arguments contain a listed failure
// fails, once, with that failure's message; one marked `lost` does its work first. The `--jq`
// filters are run by jq itself. A published release's files cannot be changed, as with GitHub's
// immutable releases. An upload that `stalls` is ended by `timeout`, and leaves a file with no
// checksum. A list is given five to a page.
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2), file = process.env.FAKE_GH;
// Files are uploaded side by side: one call at a time has the state.
const lock = file + '.lock', wait = new Int32Array(new SharedArrayBuffer(4));
for (;;) {
  try { fs.mkdirSync(lock); break; } catch (e) { if (e.code !== 'EEXIST') throw e; Atomics.wait(wait, 0, 0, 5); }
}
process.on('exit', () => fs.rmdirSync(lock));
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const line = args.join(' ');
const breaks = state.failures.findIndex(([when]) => line.includes(when));
const [, failure, lost] = breaks < 0 ? [] : state.failures.splice(breaks, 1)[0];
const done = (answer = '') => {
  fs.writeFileSync(file, JSON.stringify(state));
  if (failure === 'stalls') process.exit(124);
  if (failure) process.stderr.write(failure + '\\n');
  else process.stdout.write(answer);
  process.exit(failure ? 1 : 0);
};
state.calls.push(line);
const sealed = (release) => {
  if (release.draft) return;
  process.stderr.write('a published release cannot be changed\\n');
  process.exit(1);
};
const upload = /^https:\\/\\/uploads\\.github\\.com\\/repos\\/o\\/r\\/releases\\/(\\d+)\\/assets\\?name=(.+)$/.exec(args[3]);
if (upload) {
  const release = state.releases.find((r) => String(r.id) === upload[1]), name = decodeURIComponent(upload[2]);
  sealed(release);
  const text = fs.readFileSync(args[args.indexOf('--input') + 1], 'utf8');
  state.uploads.push(name);
  if (failure === 'stalls') release.assets.push({ id: state.next++, name, size: 0, digest: null });
  else if (release.assets.some((a) => a.name === name)) {
    process.stderr.write('HTTP 422 already_exists\\n');
    process.exit(1);
  }
  if (failure) done();
  const digest = 'sha256:' + createHash('sha256').update(text).digest('hex');
  release.assets.push({ id: state.next++, name, size: text.length, digest, text });
  done();
}
if (failure && !lost) done();
if (args[1] === 'graphql') {
  const nodes = state.releases.map((r) => ({ databaseId: r.id, name: r.name, isDraft: r.draft, createdAt: r.created_at }));
  const input = JSON.stringify({ data: { repository: { releases: { nodes } } } });
  done(execFileSync('jq', ['-r', args[args.indexOf('--jq') + 1]], { input }));
}
const fields = {};
args.forEach((flag, i) => {
  if (flag !== '-f' && flag !== '-F') return;
  const [, name, value] = /^(\\w+)=(.*)$/.exec(args[i + 1]);
  fields[name] = flag === '-F' ? value === 'true' : value;
});
const url = args.find((a) => a.startsWith('repos/')).split('?')[0];
const [, first, second] = url.replace('repos/o/r/releases', '').split('/');
const release = state.releases.find((r) => String(r.id) === first);
let answer;
if (args.includes('DELETE') && first === 'assets') {
  sealed(state.releases.find((r) => r.assets.some((a) => String(a.id) === second)));
  for (const r of state.releases) r.assets = r.assets.filter((a) => String(a.id) !== second);
} else if (args.includes('DELETE')) state.releases = state.releases.filter((r) => r !== release);
else if (args.includes('POST')) {
  answer = { id: state.next++, assets: [], created_at: new Date().toISOString().slice(0, 19) + 'Z', ...fields };
  state.releases.unshift(answer);
} else if (args.includes('PATCH')) answer = Object.assign(release, fields);
else {
  answer = second === 'assets' ? release.assets : state.releases;
  if (!args.includes('--paginate')) answer = answer.slice(0, 5);
}
const filter = args[args.indexOf('--jq') + 1];
done(answer && execFileSync('jq', ['-r', filter], { input: JSON.stringify(answer) }));
`;

const published = {
  id: 1,
  tag_name: 'dev-1.1.8',
  name: 'Patch 1.1.8',
  draft: false,
  created_at: '2026-12-01T00:00:00Z',
  assets: [],
};

const manifest = JSON.stringify({ version: '1.1.9', gitSha: '0123456789abcdef' });

/** Runs the steps given for `version`, each over its own files, against one GitHub. */
function run(steps, { version = '1.1.9', releases = [published], failures = [] } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'patch-publish-'));
  mkdirSync(join(cwd, 'bin'));
  writeFileSync(join(cwd, 'bin/gh'), GH);
  writeFileSync(join(cwd, 'bin/sleep'), '#!/bin/sh\n');
  // macOS has only shasum.
  writeFileSync(join(cwd, 'bin/sha256sum'), '#!/bin/sh\nexec shasum -a 256 "$@"\n');
  // Nor has it timeout.
  writeFileSync(join(cwd, 'bin/timeout'), '#!/bin/sh\necho "limit $1" >&2\nshift\nexec "$@"\n');
  for (const name of ['gh', 'sleep', 'sha256sum', 'timeout'])
    chmodSync(join(cwd, 'bin', name), 0o755);
  const github = join(cwd, 'github');
  writeFileSync(github, JSON.stringify({ releases, failures, next: 100, calls: [], uploads: [] }));
  const runs = steps.map(([step, files], i) => {
    const dir = join(cwd, `files${i}`);
    mkdirSync(dir);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return spawnSync('bash', [SCRIPT, step, version, dir], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        HOME: process.env.HOME,
        FAKE_GH: github,
        GITHUB_REPOSITORY: 'o/r',
      },
    });
  });
  const state = JSON.parse(readFileSync(github, 'utf8'));
  rmSync(cwd, { recursive: true });
  const made = state.releases.filter((r) => r.tag_name === `dev-${version}`);
  assert.ok(made.length <= 1, 'one release for a version');
  const holds = Object.fromEntries((made[0]?.assets ?? []).map((a) => [a.name, a.text]));
  return { runs, state, release: made[0], holds };
}

const early = { 'Patch.dmg': 'mac', 'patch-server.tar.gz': 'server', 'desktop-latest.json': 'old' };
const signed = {
  'Patch.dmg': 'mac',
  'patch-server.tar.gz': 'server',
  'desktop-latest.json': 'new',
  'Patch.apk': 'phone',
  'release.json': manifest,
};

test('what is staged is a draft, and publishing uploads only what is missing or differs', () => {
  const staged = run([['stage', early]]);
  assert.equal(staged.runs[0].status, 0, staged.runs[0].stderr);
  assert.deepEqual([staged.release.draft, staged.release.name], [true, 'Staged 1.1.9']);
  assert.deepEqual(staged.holds, early);

  const { runs, state, release, holds } = run([
    ['stage', early],
    ['publish', signed],
  ]);
  assert.equal(runs[1].status, 0, runs[1].stderr);
  assert.deepEqual(holds, signed);
  assert.deepEqual(state.uploads.slice(3).sort(), [
    'Patch.apk',
    'desktop-latest.json',
    'release.json',
  ]);
  assert.deepEqual(
    [release.draft, release.prerelease, release.name, release.body],
    [false, true, 'Patch 1.1.9', 'Development build 1.1.9 of 01234567.'],
  );
});

test('staged again, a draft keeps what it has and gets the rest', () => {
  const { runs, state, holds } = run([
    ['stage', { 'Patch.dmg': 'mac', 'desktop-latest.json': 'before' }],
    ['stage', early],
  ]);
  for (const { status, stderr } of runs) assert.equal(status, 0, stderr);
  assert.deepEqual(holds, early);
  assert.equal(state.releases.length, 2);
  assert.deepEqual(state.uploads.slice(2).sort(), ['desktop-latest.json', 'patch-server.tar.gz']);
});

test('a staged file that is not the signed one is never published', () => {
  const { runs, holds } = run([
    ['stage', { ...early, 'Patch.dmg': 'bad', 'extra.sh': 'not in the release' }],
    ['publish', signed],
  ]);
  assert.equal(runs[1].status, 0, runs[1].stderr);
  assert.deepEqual(holds, signed);
});

test('a file past the first page of a draft is held to the signed release like the rest', () => {
  const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`a${i}.txt`, 'a']));
  const { runs, holds } = run([
    ['stage', { ...many, 'z.sh': 'not in the release' }],
    ['publish', signed],
  ]);
  for (const { status, stderr } of runs) assert.equal(status, 0, stderr);
  assert.deepEqual(holds, signed);
});

test('staging removes drafts left by releases that failed, and nothing else', () => {
  const releases = [
    { ...published, id: 3, tag_name: 'dev-1.1.7', name: 'Staged 1.1.7', draft: true },
    // A Mac app's, which another workflow is filling.
    { ...published, id: 2, tag_name: 'dev-1.1.8-mac', name: 'Staged 1.1.8-mac', draft: true },
    { ...published, id: 4, tag_name: 'dev-1.1.6', name: 'Staged 1.1.6', draft: false },
  ];
  const { runs, state } = run([['stage', early]], { releases });
  assert.equal(runs[0].status, 0, runs[0].stderr);
  assert.deepEqual(state.releases.map((r) => r.id).slice(1), [2, 4]);
});

test('a Mac app that lands later is a release of its own, and the one already out stays as it was', () => {
  const assets = [{ id: 9, name: 'Patch.dmg', text: 'the app before' }];
  const out = { ...published, tag_name: 'dev-1.1.9', name: 'Patch 1.1.9', assets };
  const failed = { ...published, id: 3, name: 'Staged 1.1.7-mac', draft: true };
  const beside = { ...published, id: 4, name: 'Staged 1.1.10', draft: true };
  const { runs, state, release, holds } = run(
    [
      ['stage', signed],
      ['publish', signed],
    ],
    { version: '1.1.8-mac', releases: [out, failed, beside] },
  );
  for (const { status, stderr } of runs) assert.equal(status, 0, stderr);
  assert.deepEqual(holds, signed);
  assert.deepEqual([release.draft, release.name], [false, 'Patch 1.1.9']);
  assert.match(
    release.body,
    /^Development build 1\.1\.9 of 01234567, with the Mac app .* 1\.1\.8\.$/,
  );
  assert.deepEqual(state.releases.slice(1), [out, beside]);
});

test('staging a Mac app leaves the draft of another that can still be on its way', () => {
  const created_at = `${new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19)}Z`;
  const draft = { ...published, draft: true, name: 'Staged 1.1.7-mac', tag_name: 'dev-1.1.7-mac' };
  const { runs, state } = run([['stage', early]], {
    version: '1.1.8-mac',
    releases: [
      { ...draft, id: 3, created_at },
      { ...draft, id: 4, name: 'Staged 1.1.6-mac' },
    ],
  });
  assert.equal(runs[0].status, 0, runs[0].stderr);
  assert.deepEqual(state.releases.map((r) => r.id).slice(1), [3]);
});

test('what is left to upload when publishing has less time before it is tried again', () => {
  const { runs, holds } = run(
    [
      ['stage', early],
      ['publish', signed],
    ],
    { failures: [['Patch.apk', 'stalls']] },
  );
  assert.equal(runs[1].status, 0, runs[1].stderr);
  assert.deepEqual(holds, signed);
  assert.match(runs[1].stderr, /Patch\.apk was not uploaded in 30 seconds/);
});

test('the list of every release with its files, megabytes of it, is never asked for', () => {
  const { runs, state } = run([
    ['stage', early],
    ['publish', signed],
  ]);
  for (const { status, stderr } of runs) assert.equal(status, 0, stderr);
  assert.deepEqual(
    state.calls.filter((c) => /repos\/o\/r\/releases(\?|$| --)/.test(c) && !c.includes('-X POST')),
    [],
  );
});

test('either step picks up where GitHub interrupted it', () => {
  for (const failure of [
    ['uploads.github.com', 'HTTP 502'],
    ['graphql', 'HTTP 502'],
    ['-X POST', 'HTTP 502'],
    ['-X POST', 'HTTP 502', 'lost'],
    ['/assets', 'HTTP 502'],
    ['-X DELETE', 'HTTP 502'],
    ['draft=false', 'HTTP 502'],
    ['draft=false', 'HTTP 502', 'lost'],
  ]) {
    const { runs, state, release, holds } = run(
      [
        ['stage', { ...early, 'gone.txt': 'gone' }],
        ['publish', signed],
      ],
      { failures: [failure] },
    );
    for (const { status, stderr } of runs) assert.equal(status, 0, `${failure}: ${stderr}`);
    assert.deepEqual(state.failures, [], failure.join());
    assert.deepEqual(holds, signed);
    assert.equal(release.draft, false);
  }
});

test('an upload that hangs is stopped alone, and has longer the next time', () => {
  const { runs, state, holds } = run([['stage', { ...early, 'a+c.txt': 'odd name' }]], {
    failures: Array(2).fill(['Patch.dmg', 'stalls']),
  });
  assert.equal(runs[0].status, 0, runs[0].stderr);
  assert.deepEqual(holds, { ...early, 'a+c.txt': 'odd name' });
  const others = state.uploads.filter((name) => name !== 'Patch.dmg');
  assert.equal(new Set(others).size, others.length);
  assert.equal(state.uploads.length - others.length, 3);
  assert.match(
    runs[0].stderr,
    /Patch\.dmg was not uploaded in 60 seconds[^]*Patch\.dmg was not uploaded in 120 seconds/,
  );
});

test('a release that cannot be completed stays a draft', () => {
  const { runs, release } = run(
    [
      ['stage', early],
      ['publish', signed],
    ],
    { failures: Array(6).fill(['release.json', 'HTTP 500']) },
  );
  assert.equal(runs[1].status, 1);
  assert.match(runs[1].stderr, /could not publish dev-1\.1\.9/);
  assert.equal(release.draft, true);
});

test('a refusal is not retried, and publishing without a draft says so', () => {
  const refused = run([['stage', early]], { failures: [['-X POST', 'HTTP 403']] });
  assert.equal(refused.runs[0].status, 1);
  assert.match(refused.runs[0].stderr, /refused this workflow's token/);
  assert.equal(refused.state.calls.filter((c) => c.includes('-X POST')).length, 1);
  const none = run([['publish', signed]]);
  assert.equal(none.runs[0].status, 1);
  assert.match(none.runs[0].stderr, /no draft of dev-1\.1\.9/);
});
