// The desktop app carries its own screens (spec/05 § Desktop web bundle): loading
// them from disk, applying a download only when it is whole, carrying API and
// WebSocket traffic to the server, and staying usable when it is down.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { BundleStore, compareVersions, type BundleManifest } from './store';
import { startWebServer, startWebServerRemembered } from './serve';
import { WebBundleSync, shouldApplyWhileIdle } from './sync';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const temp = (): string => mkdtempSync(join(tmpdir(), 'patch-web-bundle-'));

/** A web folder as the build lays it out. */
function webDir(version: string, assets: Record<string, string>, body = version): string {
  const dir = temp();
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html><body>${body}</body></html>`);
  writeFileSync(join(dir, 'version.json'), JSON.stringify({ version }));
  for (const [name, content] of Object.entries(assets))
    writeFileSync(join(dir, 'assets', name), content);
  return dir;
}

/** The manifest the server would publish for a set of files. */
function manifestOf(version: string, files: Record<string, string>): BundleManifest {
  return {
    version,
    files: Object.entries(files).map(([path, content]) => ({
      path,
      size: Buffer.byteLength(content),
      sha256: sha(content),
    })),
  };
}
const fetcher = (files: Record<string, string>) => async (path: string) =>
  new Uint8Array(
    Buffer.from(
      files[path] ??
        (() => {
          throw new Error(`no ${path}`);
        })(),
    ),
  );

const get = (origin: string, path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const req = httpRequest(origin + path, { headers }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    },
  );

// --- versions ---------------------------------------------------------------

test('versions compare numerically, not as text', () => {
  assert.ok(compareVersions('1.1.3552', '1.1.3544') > 0);
  assert.ok(compareVersions('1.1.999', '1.1.1000') < 0);
  assert.equal(compareVersions('1.1.5', '1.1.5'), 0);
  assert.throws(() => compareVersions('dev', '1.1.5'));
});

// --- the store: only whole versions ----------------------------------------

test('with nothing downloaded the app runs the screens it shipped with', () => {
  const shipped = webDir('1.1.3544', {});
  const store = new BundleStore(temp(), shipped);
  assert.equal(store.active().version, '1.1.3544');
  assert.equal(store.active().source, 'shipped');
  assert.equal(store.staged(), null);
});

test('missing shipped screens are a fault that says so, not an empty window', () => {
  const store = new BundleStore(temp(), join(temp(), 'gone'));
  assert.throws(() => store.active(), /screens this app carries are missing/);
});

test('a download is staged whole, and only runs once applied', async () => {
  const files = {
    'index.html': '<html>new</html>',
    'version.json': '{"version":"1.1.3552"}',
    'assets/a-1.js': 'one',
  };
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  await store.install(manifestOf('1.1.3552', files), fetcher(files));
  assert.equal(store.active().version, '1.1.3544', 'downloading does not switch what runs');
  assert.equal(store.staged()?.version, '1.1.3552');
  store.apply('1.1.3552');
  assert.equal(store.active().version, '1.1.3552');
  assert.equal(store.active().source, 'downloaded');
  assert.equal(store.staged(), null);
});

test('a file that arrives with the wrong checksum leaves no version behind', async () => {
  const files = { 'index.html': 'real', 'version.json': '{"version":"1.1.3552"}' };
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const lying = async (p: string) =>
    new Uint8Array(Buffer.from(p === 'index.html' ? 'tampered' : files[p as keyof typeof files]));
  await assert.rejects(store.install(manifestOf('1.1.3552', files), lying), /checksum|bytes/);
  assert.equal(store.staged(), null);
  assert.deepEqual(readdirSync(join((store as unknown as { dir: string }).dir, 'versions')), []);
});

test('a download that stops half way is not a version and cannot be applied', async () => {
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}', 'assets/b.js': 'y' };
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const dropped = async (p: string) => {
    if (p === 'assets/b.js') throw new Error('connection lost');
    return new Uint8Array(Buffer.from(files[p as keyof typeof files]));
  };
  await assert.rejects(store.install(manifestOf('1.1.3552', files), dropped), /connection lost/);
  assert.equal(store.staged(), null);
  assert.throws(() => store.apply('1.1.3552'), /not a complete download/);
  assert.equal(store.active().version, '1.1.3544');
});

test('a version missing a file after the fact is not whole, so it is not applied', async () => {
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}' };
  const dir = temp();
  const store = new BundleStore(dir, webDir('1.1.3544', {}));
  await store.install(manifestOf('1.1.3552', files), fetcher(files));
  rmSync(join(dir, 'versions', '1.1.3552', 'index.html'));
  assert.equal(store.staged(), null);
  assert.throws(() => store.apply('1.1.3552'), /not a complete download/);
});

test('a manifest naming a file outside the bundle is refused', async () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const evil: BundleManifest = {
    version: '1.1.3552',
    files: [{ path: '../escape.txt', size: 1, sha256: sha('x') }],
  };
  await assert.rejects(store.install(evil, fetcher({ '../escape.txt': 'x' })), /outside itself/);
});

test('a newer shipped app beats an older download', async () => {
  const dir = temp();
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}' };
  const first = new BundleStore(dir, webDir('1.1.3544', {}));
  await first.install(manifestOf('1.1.3552', files), fetcher(files));
  first.apply('1.1.3552');
  const reinstalled = new BundleStore(dir, webDir('1.1.3600', {}));
  assert.equal(reinstalled.active().version, '1.1.3600');
  assert.equal(reinstalled.active().source, 'shipped');
});

test('an unreadable pointer is said loudly and the shipped screens run', () => {
  const dir = temp();
  writeFileSync(join(dir, 'current.json'), '{not json');
  const said: string[] = [];
  const store = new BundleStore(dir, webDir('1.1.3544', {}), (m) => said.push(m));
  assert.equal(store.active().version, '1.1.3544');
  assert.match(said.join(), /unreadable/);
});

test('older downloads are pruned, keeping the running one and two before', async () => {
  const dir = temp();
  const store = new BundleStore(dir, webDir('1.1.3000', {}));
  for (const n of [3001, 3002, 3003, 3004]) {
    const v = `1.1.${n}`;
    const files = { 'index.html': v, 'version.json': `{"version":"${v}"}` };
    await store.install(manifestOf(v, files), fetcher(files));
    store.apply(v);
  }
  assert.deepEqual(readdirSync(join(dir, 'versions')).sort(), ['1.1.3002', '1.1.3003', '1.1.3004']);
});

// --- loading from disk ------------------------------------------------------

async function serveWith(shipped: string, storeDir = temp(), upstream = 'http://127.0.0.1:9') {
  const store = new BundleStore(storeDir, shipped);
  const server = await startWebServer({ store, upstream, port: 0, log: () => undefined });
  return { store, server };
}

test('the window loads its screens from disk, with the server never asked', async () => {
  const { server } = await serveWith(webDir('1.1.3544', { 'index-A.js': 'console.log(1)' }));
  try {
    const page = await get(server.origin, '/app/chats/abc');
    assert.equal(page.status, 200);
    assert.match(page.body, /1\.1\.3544/);
    assert.equal(page.headers['cache-control'], 'no-store');
    const asset = await get(server.origin, '/app/assets/index-A.js');
    assert.equal(asset.status, 200);
    assert.match(String(asset.headers['content-type']), /javascript/);
    assert.match(String(asset.headers['cache-control']), /immutable/);
  } finally {
    await server.close();
  }
});

test('a chunk of the version a window booted from is still served after a newer one is applied', async () => {
  const dir = temp();
  const shipped = webDir('1.1.3544', { 'SettingsRoute-OLD.js': 'old settings' });
  const store = new BundleStore(dir, shipped);
  const files = {
    'index.html': 'new',
    'version.json': '{"version":"1.1.3552"}',
    'assets/SettingsRoute-NEW.js': 'new settings',
  };
  await store.install(manifestOf('1.1.3552', files), fetcher(files));
  store.apply('1.1.3552');
  const server = await startWebServer({
    store,
    upstream: 'http://127.0.0.1:9',
    port: 0,
    log: () => undefined,
  });
  try {
    assert.equal(
      (await get(server.origin, '/app/assets/SettingsRoute-OLD.js')).body,
      'old settings',
    );
    assert.equal(
      (await get(server.origin, '/app/assets/SettingsRoute-NEW.js')).body,
      'new settings',
    );
    assert.match((await get(server.origin, '/app/')).body, /new/);
  } finally {
    await server.close();
  }
});

test('an asset nobody holds is a plain 404, never the shell', async () => {
  const { server } = await serveWith(webDir('1.1.3544', {}));
  try {
    const res = await get(server.origin, '/app/assets/nope-1.js');
    assert.equal(res.status, 404);
    assert.match(String(res.headers['content-type']), /text\/plain/);
  } finally {
    await server.close();
  }
});

test('a path climbing out of the bundle is not served', async () => {
  const { server } = await serveWith(webDir('1.1.3544', {}));
  try {
    const res = await get(server.origin, '/app/assets/..%2f..%2f..%2fetc%2fpasswd');
    assert.equal(res.status, 404);
  } finally {
    await server.close();
  }
});

test('a missing index.html is a real fault, stated', async () => {
  const shipped = webDir('1.1.3544', {});
  const { server } = await serveWith(shipped);
  rmSync(join(shipped, 'index.html'));
  try {
    const res = await get(server.origin, '/app/');
    assert.equal(res.status, 500);
    assert.match(res.body, /screens are missing/);
  } finally {
    await server.close();
  }
});

// --- the server: API and WebSocket carried through ---------------------------

async function fakeServer(): Promise<{
  origin: string;
  server: Server;
  seen: string[];
  close(): Promise<void>;
}> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(
      `${req.method} ${req.url} host=${req.headers.host} origin=${req.headers.origin ?? ''}`,
    );
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    seen.push(`WS ${req.url} origin=${req.headers.origin ?? ''}`);
    ws.on('message', (m) => ws.send(`echo:${m}`));
    ws.on('close', () => undefined);
    if (req.url?.includes('refuse')) ws.close(4426, 'too old');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    server,
    seen,
    close: () =>
      new Promise<void>((r) => {
        wss.close();
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

test('API requests reach the server, addressed to it', async () => {
  const upstream = await fakeServer();
  const { server } = await serveWith(webDir('1.1.3544', {}), temp(), upstream.origin);
  try {
    const res = await get(server.origin, '/api/chats?x=1', { origin: server.origin });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { ok: true, path: '/api/chats?x=1' });
    const host = new URL(upstream.origin).host;
    assert.equal(upstream.seen[0], `GET /api/chats?x=1 host=${host} origin=${upstream.origin}`);
  } finally {
    await server.close();
    await upstream.close();
  }
});

test("a WebSocket is carried through, with the server's own close code intact", async () => {
  const upstream = await fakeServer();
  const { server } = await serveWith(webDir('1.1.3544', {}), temp(), upstream.origin);
  try {
    const ws = new WebSocket(`ws://${new URL(server.origin).host}/ws`, { origin: server.origin });
    const echoed = await new Promise<string>((resolve, reject) => {
      ws.on('open', () => ws.send('hello'));
      ws.on('message', (m) => resolve(String(m)));
      ws.on('error', reject);
    });
    assert.equal(echoed, 'echo:hello');
    assert.match(upstream.seen.join('\n'), new RegExp(`WS /ws origin=${upstream.origin}`));
    ws.close();
    const refused = new WebSocket(`ws://${new URL(server.origin).host}/ws?refuse`);
    const code = await new Promise<number>((resolve) => refused.on('close', (c) => resolve(c)));
    assert.equal(code, 4426);
  } finally {
    await server.close();
    await upstream.close();
  }
});

test('with the server down the app still opens; its calls fail as a network error would', async () => {
  const down = await fakeServer();
  const dead = down.origin;
  await down.close();
  const { server } = await serveWith(webDir('1.1.3544', {}), temp(), dead);
  try {
    const page = await get(server.origin, '/app/');
    assert.equal(page.status, 200, 'the screens load with no server');
    await assert.rejects(get(server.origin, '/api/chats'), /socket hang up|ECONNRESET|aborted/);
    const ws = new WebSocket(`ws://${new URL(server.origin).host}/ws`);
    const closed = await new Promise<string>((resolve) => {
      ws.on('error', () => resolve('error'));
      ws.on('close', () => resolve('close'));
    });
    assert.ok(closed === 'error' || closed === 'close');
  } finally {
    await server.close();
  }
});

test('the app keeps its port between launches so the page keeps its stored data', async () => {
  const file = join(temp(), 'not', 'yet', 'web-port.json');
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const first = await startWebServerRemembered(file, {
    store,
    upstream: 'http://127.0.0.1:9',
    log: () => undefined,
  });
  const port = new URL(first.origin).port;
  await first.close();
  const second = await startWebServerRemembered(file, {
    store,
    upstream: 'http://127.0.0.1:9',
    log: () => undefined,
  });
  assert.equal(new URL(second.origin).port, port);
  await second.close();
});

test('a remembered port someone else holds is said and replaced', async () => {
  const file = join(temp(), 'web-port.json');
  const blocker = createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
  const held = (blocker.address() as { port: number }).port;
  writeFileSync(file, JSON.stringify({ port: held }));
  const said: string[] = [];
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const server = await startWebServerRemembered(file, {
    store,
    upstream: 'http://127.0.0.1:9',
    log: (m) => said.push(m),
  });
  assert.notEqual(new URL(server.origin).port, String(held));
  assert.match(said.join(), /held by something else/);
  assert.ok(existsSync(file));
  await server.close();
  blocker.close();
});

// --- keeping current ---------------------------------------------------------

function fakeFeed(version: string, files: Record<string, string>, autoUpdate = true) {
  const manifest = {
    ...manifestOf(version, files),
    protocol: 13,
    minSurfaceProtocol: 11,
    autoUpdate,
  };
  const calls: string[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    calls.push(url);
    const path = new URL(url).pathname;
    if (path === '/api/web-bundle') return new Response(JSON.stringify(manifest), { status: 200 });
    const rel = decodeURIComponent(path.replace('/app/', ''));
    return rel in files ? new Response(files[rel]) : new Response('no', { status: 404 });
  };
  return { fetchImpl, calls };
}

test('a newer version on the server is downloaded and staged, not run', async () => {
  const files = { 'index.html': 'n', 'version.json': '{"version":"1.1.3552"}' };
  const { fetchImpl, calls } = fakeFeed('1.1.3552', files);
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const sync = new WebBundleSync(store, 'https://patch.example', fetchImpl);
  await sync.check();
  assert.equal(sync.staged()?.version, '1.1.3552');
  assert.equal(store.active().version, '1.1.3544');
  assert.equal(sync.autoUpdate, true);
  assert.ok(calls.every((u) => u.startsWith('https://patch.example/')));
  const applied = sync.apply();
  assert.equal(applied?.version, '1.1.3552');
  assert.equal(store.active().version, '1.1.3552');
});

test('a version already held is not downloaded again', async () => {
  const files = { 'index.html': 'n', 'version.json': '{"version":"1.1.3544"}' };
  const { fetchImpl, calls } = fakeFeed('1.1.3544', files);
  const sync = new WebBundleSync(
    new BundleStore(temp(), webDir('1.1.3544', {})),
    'https://p',
    fetchImpl,
  );
  await sync.check();
  assert.deepEqual(calls, ['https://p/api/web-bundle']);
});

test('a download that fails its check is an error, and nothing is staged', async () => {
  const files = { 'index.html': 'n', 'version.json': '{"version":"1.1.3552"}' };
  const feed = fakeFeed('1.1.3552', files);
  const lying = async (url: string): Promise<Response> =>
    url.endsWith('index.html') ? new Response('tampered') : feed.fetchImpl(url);
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const sync = new WebBundleSync(store, 'https://p', lying);
  await assert.rejects(sync.check(), /checksum|bytes/);
  assert.equal(sync.staged(), null);
});

test('a server that cannot be reached is an error from the check, not "up to date"', async () => {
  const down = async (): Promise<Response> => {
    throw new Error('connect ECONNREFUSED');
  };
  const sync = new WebBundleSync(
    new BundleStore(temp(), webDir('1.1.3544', {})),
    'https://p',
    down,
  );
  await assert.rejects(sync.check(), /ECONNREFUSED/);
});

test('a server that publishes no bundle leaves the shipped screens standing', async () => {
  const none = async (): Promise<Response> => new Response('{}', { status: 404 });
  const sync = new WebBundleSync(
    new BundleStore(temp(), webDir('1.1.3544', {})),
    'https://p',
    none,
  );
  await sync.check();
  assert.equal(sync.staged(), null);
});

test('it applies by itself only when auto-update is on, nothing is in front of the person and no call is live', () => {
  const ok = {
    autoUpdate: true,
    staged: true,
    inCall: false,
    windows: [{ visible: true, focused: false }],
  };
  assert.equal(shouldApplyWhileIdle(ok), true);
  assert.equal(shouldApplyWhileIdle({ ...ok, autoUpdate: false }), false);
  assert.equal(shouldApplyWhileIdle({ ...ok, staged: false }), false);
  assert.equal(shouldApplyWhileIdle({ ...ok, inCall: true }), false);
  assert.equal(shouldApplyWhileIdle({ ...ok, windows: [{ visible: true, focused: true }] }), false);
  assert.equal(shouldApplyWhileIdle({ ...ok, windows: [] }), true);
});
