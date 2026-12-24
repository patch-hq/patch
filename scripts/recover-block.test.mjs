// The recovery block in deploy.md is pasted into a terminal in an emergency, so its failures are
// tested: it is extracted from the doc and run with a stub installer, a curl shim and local files.
// Whenever something fails the installer must not run and the exit status must not be zero.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const doc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'deploy.md'), 'utf8');
const block = doc
  .split('<!-- recover:start -->')[1]
  .split('<!-- recover:end -->')[0]
  .replace(/^```.*\n/gm, '');

const release = (tag, prerelease, at) => ({
  tag_name: tag,
  prerelease,
  draft: false,
  published_at: at,
});

/** A home on version 1.1.100 and a "GitHub" offering `releases`, whose newest dev build is 1.1.200. */
function scene({ channel = 'dev', releases, hash } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'patch-recover-'));
  const home = join(root, 'home');
  mkdirSync(join(home, 'data'), { recursive: true });
  mkdirSync(join(home, 'current'));
  writeFileSync(join(home, 'current/build-info.json'), JSON.stringify({ version: '1.1.100' }));
  if (channel !== null) writeFileSync(join(home, 'data/release-channel'), `${channel}\n`);

  const files = join(root, 'files');
  mkdirSync(join(files, 'patch-server-1.1.200'), { recursive: true });
  writeFileSync(
    join(files, 'patch-server-1.1.200/install'),
    `#!/bin/sh\necho "$*" >> "${join(root, 'installer-ran')}"\n`,
  );
  chmodSync(join(files, 'patch-server-1.1.200/install'), 0o755);
  spawnSync('tar', ['-czf', 'patch-server.tar.gz', 'patch-server-1.1.200'], { cwd: files });
  const sum =
    hash ??
    createHash('sha256')
      .update(readFileSync(join(files, 'patch-server.tar.gz')))
      .digest('hex');
  writeFileSync(join(files, 'patch-server.tar.gz.sha256'), `${sum}  patch-server.tar.gz\n`);
  writeFileSync(
    join(root, 'releases.json'),
    JSON.stringify(
      releases ?? [
        release('v1.1.50', false, '2026-11-25T00:00:00Z'),
        release('dev-1.1.200', true, '2026-12-20T00:00:00Z'),
      ],
    ),
  );

  const bin = join(root, 'bin');
  mkdirSync(bin);
  const shim = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // `curl` serves the release list and the files of the tag the block should pick, and nothing else.
  shim(
    'curl',
    `[ -f "${root}/curl-fails" ] && exit 22
out="" prev=""
for a in "$@"; do [ "$prev" != -o ] || out="$a"; prev="$a"; done
for a in "$@"; do
  case "$a" in
    https://api.github.com/repos/patch-hq/patch/releases*) cp "${root}/releases.json" "$out" ;;
    https://github.com/patch-hq/patch/releases/download/dev-1.1.200/*) cp "${files}/\${a##*/}" . ;;
    https://*) echo "curl shim: unexpected $a" >&2; exit 22 ;;
  esac
done`,
  );
  shim('sha256sum', 'exec shasum -a 256 "$@"');
  return { root, home };
}

/** Runs the block as pasted (the home is this scene's), then reports its status: the shell stays open. */
function paste({ root, home }, edit = (b) => b) {
  const text = edit(block.replace(/^home=~\/\.patch-server/m, `home=${home}`));
  writeFileSync(join(root, 'block.sh'), `${text}\necho "still here, block status $?"\n`);
  return spawnSync('sh', [join(root, 'block.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TMPDIR: root },
  });
}
const blockStatus = (r) => Number(/still here, block status (\d+)/.exec(r.stdout)?.[1] ?? NaN);
const ran = ({ root }) => existsSync(join(root, 'installer-ran'));

test('the newest release of the followed channel is installed into the home', () => {
  const s = scene();
  const r = paste(s);
  assert.equal(blockStatus(r), 0, r.stderr);
  assert.equal(readFileSync(join(s.root, 'installer-ran'), 'utf8').trim(), `--home ${s.home}`);
});

test('a system service gets the flags set at the top', () => {
  const s = scene();
  const r = paste(s, (b) => b.replace(/flags=$/m, "flags='--system --user patch'"));
  assert.equal(blockStatus(r), 0, r.stderr);
  assert.equal(
    readFileSync(join(s.root, 'installer-ran'), 'utf8').trim(),
    `--home ${s.home} --system --user patch`,
  );
});

test('a server with no channel file follows stable, and does not install an older stable over a newer build', () => {
  const s = scene({ channel: null });
  const r = paste(s);
  assert.ok(blockStatus(r) > 0);
  assert.match(r.stderr, /no stable release newer than 1\.1\.100/);
  assert.equal(ran(s), false);
});

/** Puts a Node in the home: a link to a file the person running the block does not own, or their own. */
function homeNode({ home, root }, { own }) {
  const node = join(home, 'node/bin/node');
  mkdirSync(dirname(node), { recursive: true });
  if (!own) return symlinkSync('/usr/bin/false', node);
  writeFileSync(
    node,
    `#!/bin/sh\ntouch "${join(root, 'home-node-ran')}"\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(node, 0o755);
}
const asSystem = (b) => b.replace(/flags=$/m, "flags='--system --user patch'");

test('a system service never runs a Node in the home that the one running the block does not own', () => {
  const s = scene();
  homeNode(s, { own: false });
  const r = paste(s, asSystem);
  assert.equal(blockStatus(r), 0, r.stderr);
  assert.equal(ran(s), true);
});

test('a system service runs the home Node when it owns it', () => {
  const s = scene();
  homeNode(s, { own: true });
  const r = paste(s, asSystem);
  assert.equal(blockStatus(r), 0, r.stderr);
  assert.ok(existsSync(join(s.root, 'home-node-ran')));
});

test('a system service with no Node it may run stops and says so', () => {
  const s = scene();
  homeNode(s, { own: false });
  const r = paste(s, (b) => asSystem(b).replace('command -v node', 'command -v no-such-node'));
  assert.ok(blockStatus(r) > 0);
  assert.match(r.stderr, /no Node to run this with/);
  assert.equal(ran(s), false);
});

const refusals = {
  'a download that fails its hash': () => scene({ hash: 'a'.repeat(64) }),
  'a release list that cannot be fetched': () => {
    const s = scene();
    writeFileSync(join(s.root, 'curl-fails'), '');
    return s;
  },
  'a release list that is not JSON': () => {
    const s = scene();
    writeFileSync(join(s.root, 'releases.json'), '<html>rate limited</html>');
    return s;
  },
  'a channel file that cannot be read': () => {
    const s = scene({ channel: null });
    mkdirSync(join(s.home, 'data/release-channel'));
    return s;
  },
  'a channel that is not one of stable and dev': () => scene({ channel: 'off' }),
  'no release newer than the one in current': () => {
    const s = scene();
    writeFileSync(join(s.home, 'current/build-info.json'), JSON.stringify({ version: '1.1.200' }));
    return s;
  },
  'no node': () => scene(),
};
for (const [what, make] of Object.entries(refusals)) {
  test(`${what}: the installer does not run and the block fails`, () => {
    const s = make();
    const r = paste(
      s,
      what === 'no node' ? (b) => b.replace('"$node" -e', '/nonexistent/node -e') : (b) => b,
    );
    assert.notEqual(blockStatus(r), 0);
    assert.ok(blockStatus(r) > 0);
    assert.equal(ran(s), false);
  });
}
