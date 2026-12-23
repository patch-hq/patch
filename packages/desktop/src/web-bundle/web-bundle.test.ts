// The desktop app carries its own screens (spec/05 § Desktop web bundle): loading
// them from disk under a fixed origin, applying a download only when it is whole,
// and keeping the sign-in when the window moves to that origin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BundleStore, compareVersions, type BundleManifest } from './store';
import { answerAppRequest, APP_ORIGIN, APP_URL, originOf } from './app-scheme';
import { CARRIED_KEYS, pickCarry, type Carried } from './origin-carry';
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

const POLICY = "default-src 'self'";
const ask = (store: BundleStore, path: string) =>
  answerAppRequest(store, `${APP_ORIGIN}${path}`, POLICY, () => undefined);

test('the window loads its screens from disk, with the server never asked', async () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', { 'index-A.js': 'console.log(1)' }));
  const page = ask(store, '/app/chats/abc');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /1\.1\.3544/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const asset = ask(store, '/app/assets/index-A.js');
  assert.equal(asset.status, 200);
  assert.match(String(asset.headers.get('content-type')), /javascript/);
  assert.match(String(asset.headers.get('cache-control')), /immutable/);
  assert.equal(await asset.text(), 'console.log(1)');
});

test('everything the app serves carries the policy it was given', () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', { 'worker-A.js': 'onmessage=null' }));
  for (const path of ['/app/', '/app/chats/abc', '/app/assets/worker-A.js', '/carry', '/', '/nope'])
    assert.equal(ask(store, path).headers.get('content-security-policy'), POLICY, path);
});

test('the app has one fixed origin, whatever the scheme looks like to Node', () => {
  assert.equal(originOf(APP_URL), 'patch://app');
  assert.equal(originOf('patch://app/app/chats/x?y=1#z'), 'patch://app');
  assert.equal(originOf('https://patch.example.com/app/'), 'https://patch.example.com');
  assert.notEqual(originOf('patch://app/'), originOf('patch://other/'));
});

test('the bare address goes to the app, and anything else on the origin is not served', async () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const root = ask(store, '/');
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), APP_URL);
  assert.equal(ask(store, '/api/chats').status, 404);
  assert.equal(
    answerAppRequest(store, 'patch://elsewhere/app/', POLICY, () => undefined).status,
    404,
  );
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
  assert.equal(await ask(store, '/app/assets/SettingsRoute-OLD.js').text(), 'old settings');
  assert.equal(await ask(store, '/app/assets/SettingsRoute-NEW.js').text(), 'new settings');
  assert.match(await ask(store, '/app/').text(), /new/);
});

test('an asset nobody holds is a plain 404, never the shell', () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  const res = ask(store, '/app/assets/nope-1.js');
  assert.equal(res.status, 404);
  assert.match(String(res.headers.get('content-type')), /text\/plain/);
});

test('a path climbing out of the bundle is not served', () => {
  const store = new BundleStore(temp(), webDir('1.1.3544', {}));
  assert.equal(ask(store, '/app/assets/..%2f..%2f..%2fetc%2fpasswd').status, 404);
});

test('a missing index.html is a real fault, stated', async () => {
  const shipped = webDir('1.1.3544', {});
  const store = new BundleStore(temp(), shipped);
  rmSync(join(shipped, 'index.html'));
  const res = ask(store, '/app/');
  assert.equal(res.status, 500);
  assert.match(await res.text(), /screens are missing/);
});

// --- the sign-in moving to the fixed origin ----------------------------------

const jwt = (iat: number): string =>
  `h.${Buffer.from(JSON.stringify({ surface_id: 's', iat })).toString('base64url')}.sig`;
const signedIn = (iat: number, key = 'key'): Carried => ({
  'patch.credential.v1': jwt(iat),
  'patch.devicePrivateKey.v1': key,
  'patch.deviceId': 'device',
});

test('the sign-in carried is the newest one, with the key it is bound to', () => {
  const pick = pickCarry([
    { origin: 'https://server.example', values: signedIn(100, 'old-key') },
    { origin: 'http://127.0.0.1:5', values: signedIn(200, 'new-key') },
  ]);
  assert.equal(pick?.origin, 'http://127.0.0.1:5');
  assert.equal(pick?.values['patch.devicePrivateKey.v1'], 'new-key');
});

test('an origin with no sign-in, or a credential without its key, carries nothing', () => {
  assert.equal(pickCarry([{ origin: 'a', values: {} }]), null);
  assert.equal(pickCarry([{ origin: 'a', values: { 'patch.credential.v1': jwt(5) } }]), null);
  assert.equal(
    pickCarry([{ origin: 'a', values: { ...signedIn(5), 'patch.credential.v1': 'x' } }]),
    null,
  );
});

test('what describes a list this device has seen is never carried', () => {
  for (const key of CARRIED_KEYS) assert.doesNotMatch(key, /feedPos|chat|drafts/i);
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
