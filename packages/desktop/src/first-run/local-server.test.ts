import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeServer, withLocalSecret } from '../test-release.js';
import { freePort, readLocalSecret, startLocalServer } from './local-server.js';

const here = dirname(fileURLToPath(import.meta.url));
const LAUNCHER = join(here, '..', '..', '..', 'server', 'release', 'patch-server');

/** A release whose server answers /api/healthz as the real one does and records the env it was given. */
function fakeRelease(root: string, gitSha = 'abc1234', server?: string): string {
  const dir = join(root, 'server-release');
  mkdirSync(join(dir, 'server/dist'), { recursive: true });
  mkdirSync(join(dir, 'web'), { recursive: true });
  cpSync(LAUNCHER, join(dir, 'patch-server'));
  writeFileSync(join(dir, 'web/index.html'), '<html></html>');
  writeFileSync(
    join(dir, 'build-info.json'),
    JSON.stringify({ release: '0.1.1', version: '0.1.1', gitSha, builtAt: 'x', serverSha: gitSha }),
  );
  writeFileSync(
    join(dir, 'server/dist/index.js'),
    server ??
      `require('node:fs').writeFileSync(process.env.PATCH_DATA_DIR + '/env.json', JSON.stringify({
  port: process.env.PORT, host: process.env.HOST, relay: process.env.PATCH_RELAY_URL ?? null,
  downloads: process.env.PATCH_DOWNLOADS_DIR, web: process.env.PATCH_WEB_DIST,
}));
${fakeServer(gitSha)}`,
  );
  return withLocalSecret(dir);
}

// realpath: on macOS tmpdir() is a symlink (/var -> /private/var) and the server
// reports the resolved path, so expected paths must be built from the same form.
const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'patch-local-')));
const opts = (root: string, over: { releaseDir?: string } = {}) => ({
  home: join(root, 'server'),
  nodePath: process.execPath,
  ...over,
  releaseDir: over.releaseDir ?? fakeRelease(root),
});

test('freePort hands out a port nothing is listening on', async () => {
  const port = await freePort();
  assert.ok(port > 1023);
  await new Promise<void>((resolve, reject) => {
    const s = createServer()
      .once('error', reject)
      .listen(port, '127.0.0.1', () => s.close(() => resolve()));
  });
});

test('starts the release against its own home, on loopback, and answers on its port', async () => {
  const root = scratch();
  const port = await freePort();
  const server = await startLocalServer({
    ...opts(root),
    port,
    relayUrl: 'wss://relay.example.com',
  });
  try {
    assert.equal(server.address, `http://127.0.0.1:${port}`);
    assert.notEqual(server.origin, server.address);
    const res = await fetch(`${server.origin}/api/healthz`);
    assert.equal(res.status, 200);
    const env = JSON.parse(readFileSync(join(root, 'server/data/env.json'), 'utf8'));
    assert.deepEqual(env, {
      port: String(port),
      host: '127.0.0.1',
      relay: 'wss://relay.example.com',
      downloads: join(root, 'server/downloads'),
      web: join(root, 'server-release/web'),
    });
    assert.ok(existsSync(join(root, 'server/logs/server.log')));
  } finally {
    await server.stop();
  }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/api/healthz`));
});

test('without a relay it sets none', async () => {
  const root = scratch();
  const server = await startLocalServer({ ...opts(root), port: await freePort() });
  try {
    assert.equal(JSON.parse(readFileSync(join(root, 'server/data/env.json'), 'utf8')).relay, null);
  } finally {
    await server.stop();
  }
});

test('seeds the downloads directory with the host builds the app carries', async () => {
  const root = scratch();
  const host = join(root, 'host');
  mkdirSync(host);
  writeFileSync(join(host, 'host-latest.json'), '{"version":"1"}');
  writeFileSync(join(host, 'patch-host-darwin-arm64.tar.gz'), 'artifact');
  const server = await startLocalServer({
    ...opts(root),
    port: await freePort(),
    hostArtifacts: host,
  });
  try {
    assert.deepEqual(readdirSync(join(root, 'server/downloads')).sort(), [
      'host-latest.json',
      'patch-host-darwin-arm64.tar.gz',
    ]);
    assert.equal(
      readFileSync(join(root, 'server/downloads/host-latest.json'), 'utf8'),
      '{"version":"1"}',
    );
  } finally {
    await server.stop();
  }
});

test('says which directory is missing when the app was built without its host', async () => {
  const root = scratch();
  await assert.rejects(
    startLocalServer({
      ...opts(root),
      port: await freePort(),
      hostArtifacts: join(root, 'nope'),
    }),
    /host builds.*nope/,
  );
});

test('a release that is not there is an error naming the path', async () => {
  const root = scratch();
  await assert.rejects(
    startLocalServer({
      ...opts(root, { releaseDir: join(root, 'missing') }),
      port: await freePort(),
    }),
    /missing/,
  );
});

test('a server that dies on start is reported with the end of its log', async () => {
  const root = scratch();
  const releaseDir = fakeRelease(
    root,
    'abc1234',
    "console.error('boom: cannot start'); process.exit(3);",
  );
  await assert.rejects(
    startLocalServer({
      ...opts(root, { releaseDir }),
      port: await freePort(),
      startTimeoutMs: 5000,
    }),
    /exited.*boom: cannot start/s,
  );
});

test('a server that never answers is stopped and reported, not waited on for ever', async () => {
  const root = scratch();
  const releaseDir = fakeRelease(root, 'abc1234', 'setInterval(() => {}, 1000);');
  await assert.rejects(
    startLocalServer({
      ...opts(root, { releaseDir }),
      port: await freePort(),
      startTimeoutMs: 600,
    }),
    /did not answer/,
  );
});

test('a relaunch replaces a server of this same release left running by a previous app', async () => {
  const root = scratch();
  const port = await freePort();
  const first = await startLocalServer({ ...opts(root), port });
  const oldPid = Number(readFileSync(join(root, 'server/server.pid'), 'utf8'));
  const second = await startLocalServer({ ...opts(root), port });
  try {
    assert.equal(second.address, first.address);
    assert.equal((await fetch(`${second.origin}/api/healthz`)).status, 200);
    const newPid = Number(readFileSync(join(root, 'server/server.pid'), 'utf8'));
    assert.notEqual(newPid, oldPid);
    assert.throws(() => process.kill(oldPid, 0), /ESRCH/);
  } finally {
    await first.stop();
    await second.stop();
  }
  assert.equal(existsSync(join(root, 'server/server.pid')), false);
});

test('a relaunch from a different app location replaces a leftover server of another build', async () => {
  const root = scratch();
  const port = await freePort();
  const old = await startLocalServer({
    ...opts(root, { releaseDir: fakeRelease(scratch(), 'old0001') }),
    port,
  });
  const fresh = await startLocalServer({ ...opts(root), port });
  try {
    const health = (await (await fetch(`${fresh.origin}/api/healthz`)).json()) as {
      gitSha: string;
    };
    assert.equal(health.gitSha, 'abc1234');
  } finally {
    await fresh.stop();
    await old.stop();
  }
});

test('a stale pid file with nothing alive behind it is ignored', async () => {
  const root = scratch();
  mkdirSync(join(root, 'server'), { recursive: true });
  writeFileSync(join(root, 'server/server.pid'), '99999999');
  const server = await startLocalServer({ ...opts(root), port: await freePort() });
  try {
    assert.equal((await fetch(`${server.origin}/api/healthz`)).status, 200);
  } finally {
    await server.stop();
  }
});

test('refuses a port held by a different build it did not start, rather than talking to it', async () => {
  const root = scratch();
  const port = await freePort();
  const other = await startLocalServer({
    ...opts(scratch(), { releaseDir: fakeRelease(scratch(), 'other999') }),
    port,
  });
  try {
    await assert.rejects(startLocalServer({ ...opts(root), port }), /already answering.*other999/s);
  } finally {
    await other.stop();
  }
});

test('refuses a program on the port that says it is this build but is not the server of this home', async () => {
  const root = scratch();
  const port = await freePort();
  // Another home: the build is no secret, and anyone can answer with it.
  const impostor = await startLocalServer({ ...opts(scratch()), port });
  try {
    await assert.rejects(
      startLocalServer({ ...opts(root), port }),
      /Something other than this computer’s/,
    );
  } finally {
    await impostor.stop();
  }
});

test('the app reaches nobody else when the server stops and another program takes its port', async () => {
  const root = scratch();
  const port = await freePort();
  const server = await startLocalServer({ ...opts(root), port });
  let asked = 0;
  const squatter = createHttpServer((_req, res) => {
    asked += 1;
    res.end('{}');
  });
  try {
    process.kill(Number(readFileSync(join(root, 'server/server.pid'), 'utf8')), 'SIGKILL');
    await assert.rejects(async () => {
      for (let i = 0; i < 1000; i++) await fetch(`${server.address}/api/healthz`);
    });
    await new Promise<void>((r) => squatter.listen(port, '127.0.0.1', r));
    await assert.rejects(
      fetch(`${server.origin}/api/chats`, { headers: { authorization: 'Bearer mine' } }),
    );
    assert.equal(asked, 0);
    // The server that comes back is reached by the same door.
    const back = await startLocalServer({ ...opts(root), port: await freePort() });
    assert.equal((await fetch(`${server.origin}/api/healthz`)).status, 200);
    await back.stop();
  } finally {
    squatter.close();
    await server.stop();
  }
});

test('reads the local secret of the server in its home, through the release launcher', async () => {
  const root = scratch();
  const o = opts(root);
  mkdirSync(join(o.home, 'data'), { recursive: true });
  writeFileSync(join(o.home, 'data', 'local-admin.token'), 'a1b2c3\n');
  assert.equal(await readLocalSecret(o), 'a1b2c3');
});

test('a server that gives no local secret is an error in the launcher’s words', async () => {
  const root = scratch();
  const o = opts(root);
  await assert.rejects(readLocalSecret(o), /did not give its local secret: .*no secret/);
});
