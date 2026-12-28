import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WAITING = ['Patch-mac-arm64.dmg', 'Patch-mac-arm64.zip'];

// GitHub's side of one release: its assets and its draft flag. Each call holds a lock, as the
// script makes several at once. A call whose arguments contain a listed failure fails, once.
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), dir = process.env.FAKE_GH;
const lock = path.join(dir, 'lock');
const nap = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
for (;;) { try { fs.mkdirSync(lock); break; } catch { nap(); } }
let code = 0;
try {
  const file = path.join(dir, 'release');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const line = args.join(' ');
  const breaks = state.failures.findIndex((f) => line.includes(f));
  if (breaks >= 0) { state.failures.splice(breaks, 1); code = 1; }
  const out = (s) => process.stdout.write(s + '\\n');
  const url = args.find((a) => a.startsWith('repos/')) ?? '';
  const id = /assets\\/(\\d+)$/.exec(url)?.[1];
  if (args[1] === 'upload') {
    // --clobber deletes the old asset first, so an upload that fails has lost it.
    for (const from of args.slice(3).filter((a) => a.startsWith('/') || a.startsWith('new/'))) {
      const name = path.basename(from);
      state.assets = state.assets.filter((a) => a.name !== name);
      const text = fs.readFileSync(from, 'utf8');
      if (code === 0) state.assets.push({ id: String(state.next++), name, text });
    }
  } else if (code === 0) {
    if (line.includes('-X DELETE')) state.assets = state.assets.filter((a) => a.id !== id);
    else if (id) state.assets.find((a) => a.id === id).name = args[args.indexOf('-f') + 1].slice(5);
    else if (line.includes('draft=')) state.draft = line.includes('draft=true');
    else if (url.includes('/tags/')) out('77');
    else for (const a of state.assets) out([a.name, a.id, Buffer.byteLength(a.text)].join(' '));
  }
  state.seen.push({ draft: state.draft, names: state.assets.map((a) => a.name) });
  fs.writeFileSync(file, JSON.stringify(state));
} finally { fs.rmdirSync(lock); }
process.exit(code);
`;

const app = (version) => ({
  [`Patch-${version}-arm64.dmg`]: `dmg ${version}`,
  [`Patch-${version}-arm64-mac.zip`]: `zip ${version}`,
  [`Patch-${version}-arm64-mac.zip.blockmap`]: `blockmap ${version}`,
  'latest-mac.yml': `feed ${version}`,
  'desktop-latest.json': `app ${version}`,
});

function release(files, signature) {
  const entries = Object.entries(files).map(([name, text]) => [
    name,
    { bytes: text.length, sha256: createHash('sha256').update(text).digest('hex') },
  ]);
  const manifest = { version: '1.1.9', files: Object.fromEntries(entries) };
  return { ...files, 'release.json': JSON.stringify(manifest), 'release.json.sig': signature };
}

function swap({ from = '1.1.7', to = '1.1.10', failures = [], waiting = {} } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'patch-swap-'));
  const rest = { 'patch-server.tar.gz': 'server', 'host-latest-linux-x64.json': 'host' };
  const before = release({ ...rest, ...app(from) }, 'old signature');
  const after = release({ ...rest, ...app(to) }, 'new signature');
  for (const dir of ['bin', 'new', 'scripts', 'github']) mkdirSync(join(cwd, dir));
  writeFileSync(join(cwd, 'bin/gh'), GH);
  writeFileSync(join(cwd, 'bin/sleep'), '#!/bin/sh\n');
  for (const name of ['gh', 'sleep']) chmodSync(join(cwd, 'bin', name), 0o755);
  const retry = readFileSync(join(ROOT, 'scripts/gh-retry.sh'), 'utf8');
  writeFileSync(join(cwd, 'scripts/gh-retry.sh'), retry);
  writeFileSync(join(cwd, 'before.json'), before['release.json']);
  for (const [name, text] of Object.entries(after)) writeFileSync(join(cwd, 'new', name), text);
  const assets = Object.entries({ ...before, ...waiting }).map(([name, text], i) => ({
    id: String(i + 1),
    name,
    text,
  }));
  const file = join(cwd, 'github/release');
  writeFileSync(file, JSON.stringify({ draft: false, next: 100, assets, failures, seen: [] }));
  const run = spawnSync(
    'bash',
    [join(ROOT, 'scripts/swap-mac-app.sh'), 'dev-1.1.9', 'before.json', 'new'],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
        FAKE_GH: join(cwd, 'github'),
        GITHUB_REPOSITORY: 'o/r',
      },
    },
  );
  const state = JSON.parse(readFileSync(file, 'utf8'));
  rmSync(cwd, { recursive: true });
  const holds = Object.fromEntries(state.assets.map((a) => [a.name, a.text]));
  return { run, state, holds, before, after };
}

/** While the release is out it is the old files or the new, and at most the two waiting. */
function neverHalfChanged({ state, before, after }) {
  const whole = [before, after].map((files) => Object.keys(files).sort().join());
  for (const { draft, names } of state.seen) {
    const shown = names.filter((n) => !WAITING.includes(n));
    if (!draft) assert.ok(whole.includes(shown.sort().join()), shown.join());
  }
}

test('a new Mac app takes the place of the old one, and is never seen half there', () => {
  const done = swap();
  assert.equal(done.run.status, 0, done.run.stderr);
  assert.deepEqual(done.holds, done.after);
  assert.equal(done.state.draft, false);
  assert.ok(done.state.seen.some((s) => s.draft));
  neverHalfChanged(done);
});

test('a swap that GitHub interrupts is picked up where it stopped', () => {
  for (const failure of [
    'name=Patch-1.1.10-arm64.dmg',
    '-X DELETE',
    'release upload dev-1.1.9 new/release.json',
    'draft=true',
    'draft=false',
  ]) {
    const done = swap({ failures: [failure] });
    assert.equal(done.run.status, 0, `${failure}: ${done.run.stderr}`);
    assert.deepEqual(done.state.failures, [], failure);
    assert.deepEqual(done.holds, done.after);
    assert.equal(done.state.draft, false);
    neverHalfChanged(done);
  }
});

test('files an earlier run left waiting are replaced, and an app already in is left alone', () => {
  const left = swap({ waiting: { [WAITING[0]]: 'half', [WAITING[1]]: 'half' } });
  assert.equal(left.run.status, 0, left.run.stderr);
  assert.deepEqual(left.holds, left.after);
  const again = swap({ from: '1.1.10' });
  assert.equal(again.run.status, 0, again.run.stderr);
  assert.deepEqual(again.holds, again.before);
});

test('a swap that cannot finish fails, and leaves nothing half-changed on show', () => {
  const done = swap({ failures: Array(6).fill('name=Patch-1.1.10-arm64.dmg') });
  assert.equal(done.run.status, 1);
  assert.match(done.run.stderr, /is a draft and no longer published/);
  assert.equal(done.state.draft, true);
  neverHalfChanged(done);
});

test('the files wait under names no server takes', () => {
  const mirror = readFileSync(join(ROOT, 'packages/server/src/release-mirror.ts'), 'utf8');
  const ignored = /STABLE_ALIAS_ASSETS = new Set\(\[([\s\S]*?)\]\)/.exec(mirror)[1];
  const script = readFileSync(join(ROOT, 'scripts/swap-mac-app.sh'), 'utf8');
  for (const name of WAITING) {
    assert.ok(ignored.includes(`'${name}'`), name);
    assert.ok(script.includes(`echo ${name} ;;`), name);
  }
});
