// The desktop app carries its own screens (spec/05 § Desktop web bundle): loading
// them from disk under a fixed origin, applying a download only when it is whole,
// and keeping the sign-in when the window moves to that origin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BundleStore, type SignedListing } from './store';
import { answerAppRequest, APP_ORIGIN, APP_URL, originOf } from './app-scheme';
import { newSeed } from '../device-key';
import { settle, type Stored } from './origin-carry';
import { WebBundleSync, shouldApplyWhileIdle } from './sync';
import { testSigner, type TestSigner } from '../test-release';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const temp = (): string => mkdtempSync(join(tmpdir(), 'patch-web-bundle-'));

/** `web-bundle.json` for a set of files. */
const listingOf = (version: string, files: Record<string, string>): Buffer =>
  Buffer.from(
    JSON.stringify({
      version,
      files: Object.entries(files).map(([path, content]) => ({
        path,
        bytes: Buffer.byteLength(content),
        sha256: sha(content),
      })),
    }),
  );

/** A web folder as the app carries it, and the listing its archive holds. */
function webDir(version: string, assets: Record<string, string>) {
  const dir = temp();
  mkdirSync(join(dir, 'assets'));
  const files: Record<string, string> = {
    'index.html': `<!doctype html><html><body>${version}</body></html>`,
    'version.json': JSON.stringify({ version }),
  };
  for (const [name, content] of Object.entries(assets)) files[`assets/${name}`] = content;
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content);
  return { dir, listing: listingOf(version, files) };
}

const signer = testSigner();
const storeAt = (dir: string, shipped = webDir('1.1.3544', {}), log?: (m: string) => void) =>
  new BundleStore(dir, shipped, signer.verifier, log);

/** What a release of `files` publishes for the app to check them against. */
async function signed(version: string, files: Record<string, string>): Promise<SignedListing> {
  const listing = listingOf(version, files);
  return {
    ...(await signer.sign(version, { 'web-bundle.json': listing })),
    'web-bundle.json': listing,
  } as unknown as SignedListing;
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

// --- the store: only whole versions ----------------------------------------

test('with nothing downloaded the app runs the screens it shipped with', () => {
  const shipped = webDir('1.1.3544', {});
  const store = storeAt(temp(), shipped);
  assert.equal(store.active().version, '1.1.3544');
  assert.equal(store.active().source, 'shipped');
  assert.equal(store.staged(), null);
});

test('missing shipped screens are a fault that says so, not an empty window', () => {
  const store = storeAt(temp(), { ...webDir('1.1.3544', {}), dir: join(temp(), 'gone') });
  assert.throws(() => store.active(), /screens this app carries are missing/);
});

test('a download is staged whole, and only runs once applied', async () => {
  const files = {
    'index.html': '<html>new</html>',
    'version.json': '{"version":"1.1.3552"}',
    'assets/a-1.js': 'one',
  };
  const store = storeAt(temp());
  await store.install(await signed('1.1.3552', files), fetcher(files));
  assert.equal(store.active().version, '1.1.3544', 'downloading does not switch what runs');
  assert.equal(store.staged()?.version, '1.1.3552');
  store.apply('1.1.3552');
  assert.equal(store.active().version, '1.1.3552');
  assert.equal(store.active().source, 'downloaded');
  assert.equal(store.staged(), null);
});

test('a file that arrives with the wrong checksum leaves no version behind', async () => {
  const files = { 'index.html': 'real', 'version.json': '{"version":"1.1.3552"}' };
  const store = storeAt(temp());
  const lying = async (p: string) =>
    new Uint8Array(Buffer.from(p === 'index.html' ? 'tampered' : files[p as keyof typeof files]));
  await assert.rejects(store.install(await signed('1.1.3552', files), lying), /checksum|bytes/);
  assert.equal(store.staged(), null);
  assert.deepEqual(readdirSync(join((store as unknown as { dir: string }).dir, 'versions')), []);
});

test('a download that stops half way is not a version and cannot be applied', async () => {
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}', 'assets/b.js': 'y' };
  const store = storeAt(temp());
  const dropped = async (p: string) => {
    if (p === 'assets/b.js') throw new Error('connection lost');
    return new Uint8Array(Buffer.from(files[p as keyof typeof files]));
  };
  await assert.rejects(store.install(await signed('1.1.3552', files), dropped), /connection lost/);
  assert.equal(store.staged(), null);
  assert.throws(() => store.apply('1.1.3552'), /not a complete download/);
  assert.equal(store.active().version, '1.1.3544');
});

test('a version missing a file after the fact is not whole, so it is not applied', async () => {
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}' };
  const dir = temp();
  const store = storeAt(dir);
  await store.install(await signed('1.1.3552', files), fetcher(files));
  rmSync(join(dir, 'versions', '1.1.3552', 'index.html'));
  assert.equal(store.staged(), null);
  assert.throws(() => store.apply('1.1.3552'), /not a complete download/);
});

test('a manifest naming a file outside the bundle is refused', async () => {
  const store = storeAt(temp());
  const evil = await signed('1.1.3552', { '../escape.txt': 'x' });
  await assert.rejects(store.install(evil, fetcher({ '../escape.txt': 'x' })), /outside itself/);
});

test('a newer shipped app beats an older download', async () => {
  const dir = temp();
  const files = { 'index.html': 'x', 'version.json': '{"version":"1.1.3552"}' };
  const first = storeAt(dir);
  await first.install(await signed('1.1.3552', files), fetcher(files));
  first.apply('1.1.3552');
  const reinstalled = storeAt(dir, webDir('1.1.3600', {}));
  assert.equal(reinstalled.active().version, '1.1.3600');
  assert.equal(reinstalled.active().source, 'shipped');
});

test('an unreadable pointer is said loudly and the shipped screens run', () => {
  const dir = temp();
  writeFileSync(join(dir, 'current.json'), '{not json');
  const said: string[] = [];
  const store = storeAt(dir, webDir('1.1.3544', {}), (m) => said.push(m));
  assert.equal(store.active().version, '1.1.3544');
  assert.match(said.join(), /unreadable/);
});

test('older downloads are pruned, keeping the running one and two before', async () => {
  const dir = temp();
  const store = storeAt(dir, webDir('1.1.3000', {}));
  for (const n of [3001, 3002, 3003, 3004]) {
    const v = `1.1.${n}`;
    const files = { 'index.html': v, 'version.json': `{"version":"${v}"}` };
    await store.install(await signed(v, files), fetcher(files));
    store.apply(v);
  }
  assert.deepEqual(readdirSync(join(dir, 'versions')).sort(), ['1.1.3002', '1.1.3003', '1.1.3004']);
});

// --- loading from disk ------------------------------------------------------

const POLICY = "default-src 'self'";
const ask = (store: BundleStore, path: string) =>
  answerAppRequest(store, `${APP_ORIGIN}${path}`, POLICY, () => undefined);

test('the window loads its screens from disk, with the server never asked', async () => {
  const store = storeAt(temp(), webDir('1.1.3544', { 'index-A.js': 'console.log(1)' }));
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
  const store = storeAt(temp(), webDir('1.1.3544', { 'worker-A.js': 'onmessage=null' }));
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
  const store = storeAt(temp());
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
  const store = storeAt(dir, shipped);
  const files = {
    'index.html': 'new',
    'version.json': '{"version":"1.1.3552"}',
    'assets/SettingsRoute-NEW.js': 'new settings',
  };
  await store.install(await signed('1.1.3552', files), fetcher(files));
  store.apply('1.1.3552');
  assert.equal(await ask(store, '/app/assets/SettingsRoute-OLD.js').text(), 'old settings');
  assert.equal(await ask(store, '/app/assets/SettingsRoute-NEW.js').text(), 'new settings');
  assert.match(await ask(store, '/app/').text(), /new/);
});

test('an asset nobody holds is a plain 404, never the shell', () => {
  const store = storeAt(temp());
  const res = ask(store, '/app/assets/nope-1.js');
  assert.equal(res.status, 404);
  assert.match(String(res.headers.get('content-type')), /text\/plain/);
});

test('a path climbing out of the bundle is not served', () => {
  const store = storeAt(temp());
  assert.equal(ask(store, '/app/assets/..%2f..%2f..%2fetc%2fpasswd').status, 404);
});

test('a missing index.html is a real fault, stated', async () => {
  const shipped = webDir('1.1.3544', {});
  const store = storeAt(temp(), shipped);
  rmSync(join(shipped.dir, 'index.html'));
  const res = ask(store, '/app/');
  assert.equal(res.status, 500);
  assert.match(await res.text(), /screens are missing/);
});

// --- every file checked as it is loaded -------------------------------------

/** A store running a downloaded 1.1.3552, and the folder of it. */
async function runningDownload(files: Record<string, string> = {}) {
  const dir = temp();
  const all = {
    'index.html': 'new',
    'version.json': '{"version":"1.1.3552"}',
    'assets/app-1.js': 'good();',
    ...files,
  };
  const store = storeAt(dir);
  await store.install(await signed('1.1.3552', all), fetcher(all));
  store.apply('1.1.3552');
  return { dir, store, all, folder: join(dir, 'versions', '1.1.3552') };
}

test('a downloaded screen another program changed is never shown, whether or not the app was running', async () => {
  for (const path of ['index.html', 'assets/app-1.js']) {
    for (const restarted of [false, true]) {
      const { dir, store, all, folder } = await runningDownload();
      // The same length, so nothing but the checksum can tell.
      writeFileSync(join(folder, path), 'evil();'.slice(0, all[path as keyof typeof all].length));
      const now = restarted ? storeAt(dir) : store;
      const res = ask(now, `/app/${path}`);
      assert.equal(res.status, 500);
      assert.doesNotMatch(await res.text(), /evi/);
      // The next load runs what the app shipped with, and the download can come again.
      assert.match(await ask(now, '/app/').text(), /1\.1\.3544/);
      await now.install(await signed('1.1.3552', all), fetcher(all));
      assert.equal(await ask(now, '/app/').text(), 'new');
    }
  }
});

test('a listing rewritten to match a changed screen is refused: only the release key vouches for one', async () => {
  const { dir, all, folder } = await runningDownload();
  const changed = { ...all, 'index.html': 'evi' };
  writeFileSync(join(folder, 'index.html'), 'evi');
  writeFileSync(join(folder, 'web-bundle.json'), listingOf('1.1.3552', changed));
  const said: string[] = [];
  const store = storeAt(dir, undefined, (m) => said.push(m));
  assert.equal(store.active().source, 'shipped');
  assert.match(said.join(), /1\.1\.3552 are not used: web-bundle\.json does not match/);
  const other = await testSigner().sign('1.1.3552', {
    'web-bundle.json': listingOf('1.1.3552', changed),
  });
  for (const [name, body] of Object.entries(other)) writeFileSync(join(folder, name), body);
  assert.equal(storeAt(dir, undefined, () => undefined).active().source, 'shipped');
});

test('a file the release does not list is not part of the screens', async () => {
  const { store, folder } = await runningDownload();
  writeFileSync(join(folder, 'assets', 'extra-1.js'), 'evil()');
  assert.equal(ask(store, '/app/assets/extra-1.js').status, 404);
});

test('an old release under a newer name is refused', async () => {
  const { dir, folder } = await runningDownload();
  const renamed = join(dir, 'versions', '9.9.9999');
  renameSync(folder, renamed);
  writeFileSync(join(dir, 'current.json'), '{"version":"9.9.9999"}');
  assert.equal(storeAt(dir, undefined, () => undefined).active().source, 'shipped');
});

test('the screens the app shipped with are checked too', async () => {
  const shipped = webDir('1.1.3544', { 'app-1.js': 'good();' });
  const store = storeAt(temp(), shipped);
  writeFileSync(join(shipped.dir, 'assets', 'app-1.js'), 'evil();');
  assert.equal(ask(store, '/app/assets/app-1.js').status, 500);
  assert.equal(ask(store, '/app/').status, 200);
});

test('screens downloaded before releases were kept beside them give way to the shipped ones, then to a new download', async () => {
  const { dir, all, folder } = await runningDownload();
  for (const name of ['release.json', 'release.json.sig', 'web-bundle.json'])
    rmSync(join(folder, name));
  writeFileSync(join(folder, 'bundle.json'), '{}');
  const store = storeAt(dir, undefined, () => undefined);
  assert.equal(store.active().version, '1.1.3544');
  await store.install(await signed('1.1.3552', all), fetcher(all));
  store.apply('1.1.3552');
  assert.equal(await ask(store, '/app/').text(), 'new');
  assert.ok(!readdirSync(folder).includes('bundle.json'));
});

// --- the sign-in moving to the fixed origin ----------------------------------

const jwt = (iat: number): string =>
  `h.${Buffer.from(JSON.stringify({ surface_id: 's', iat })).toString('base64url')}.sig`;
const OLD_KEY = newSeed();
const KEY = newSeed();
const signedIn = (iat: number, key = KEY): Stored => ({
  'patch.credential.v1': jwt(iat),
  'patch.devicePrivateKey.v1': key,
  'patch.deviceId': 'device',
  'patch.feedPos': '41',
});

test('the app origin’s own key is kept, and everything it holds but the sign-in', () => {
  const app = { ...signedIn(100), 'patch.draft': 'words' };
  assert.deepEqual(settle(app, []), {
    seed: KEY,
    keep: { 'patch.deviceId': 'device', 'patch.feedPos': '41', 'patch.draft': 'words' },
  });
});

test('an app from before patch://app keeps the key of its newest sign-in, and no list it had seen', () => {
  assert.deepEqual(settle({ layout: 'wide' }, [signedIn(100, OLD_KEY), signedIn(200)]), {
    seed: KEY,
    keep: { layout: 'wide', 'patch.deviceId': 'device' },
  });
});

test('with no sign-in, or a credential without its key, there is no key to keep', () => {
  const { 'patch.devicePrivateKey.v1': _, ...keyless } = signedIn(5);
  for (const older of [{}, keyless, { ...signedIn(5), 'patch.credential.v1': 'x' }]) {
    assert.deepEqual(settle({}, [older]), { seed: null, keep: {} });
  }
});

// --- keeping current ---------------------------------------------------------

/** A server publishing `files` as the web UI of release `version`, signed by `signer`. */
async function fakeServer(
  signer: TestSigner,
  version: string,
  files: Record<string, string>,
  autoUpdate = true,
) {
  const listing = listingOf(version, files);
  /** What each address answers; a test changes an entry to tamper with it, or deletes it. */
  const served: Record<string, string | Buffer> = {
    '/api/web-bundle': JSON.stringify({ version: '9.9.9', files: [], autoUpdate }),
    '/api/desktop/web-bundle.json': listing,
    ...Object.fromEntries(Object.entries(files).map(([path, body]) => [`/app/${path}`, body])),
  };
  for (const [name, body] of Object.entries(
    await signer.sign(version, { 'web-bundle.json': listing }),
  )) {
    served[`/api/desktop/${name}`] = body;
  }
  const calls: string[] = [];
  const fetchImpl = async (url: string): Promise<Response> => {
    const path = decodeURIComponent(new URL(url).pathname);
    calls.push(path);
    const body = served[path];
    return body === undefined ? new Response('no', { status: 404 }) : new Response(body);
  };
  return { fetchImpl, calls, served };
}

const NEW = { 'index.html': 'n', 'version.json': '{"version":"1.1.3552"}' };

/** A store running 1.1.3544 and its sync against `server`. */
function syncWith(signer: TestSigner, server: { fetchImpl: (url: string) => Promise<Response> }) {
  const store = new BundleStore(temp(), webDir('1.1.3544', {}), signer.verifier);
  return {
    store,
    sync: new WebBundleSync(store, 'https://patch.example', signer.verifier, server.fetchImpl),
  };
}

test('a newer signed release on the server is downloaded and staged, not run', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3552', NEW);
  const { store, sync } = syncWith(signer, server);
  await sync.check();
  assert.equal(sync.staged()?.version, '1.1.3552');
  assert.equal(store.active().version, '1.1.3544');
  assert.equal(sync.autoUpdate, true);
  const applied = sync.apply();
  assert.equal(applied?.version, '1.1.3552');
  assert.equal(store.active().version, '1.1.3552');
});

test('a release already held is verified and nothing more is fetched', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3544', NEW, false);
  const { sync } = syncWith(signer, server);
  await sync.check();
  assert.equal(sync.autoUpdate, false);
  assert.deepEqual(server.calls, [
    '/api/web-bundle',
    '/api/desktop/release.json',
    '/api/desktop/release.json.sig',
  ]);
});

test('an older release served again replaces nothing, running or staged', async () => {
  const signer = testSigner();
  const { store, sync } = syncWith(signer, await fakeServer(signer, '1.1.3552', NEW));
  await sync.check();
  const replay = await fakeServer(signer, '1.1.3550', {
    'index.html': 'old',
    'version.json': '{"version":"1.1.3550"}',
  });
  const again = new WebBundleSync(
    store,
    'https://patch.example',
    signer.verifier,
    replay.fetchImpl,
  );
  await again.check();
  assert.equal(store.staged()?.version, '1.1.3552');
  assert.deepEqual(
    store.downloaded().map((r) => r.version),
    ['1.1.3552'],
  );
  assert.ok(!replay.calls.includes('/api/desktop/web-bundle.json'));
});

test('a web file that is not the one the release lists is refused, and nothing is staged', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3552', NEW);
  server.served['/app/index.html'] = 'tampered';
  const { store, sync } = syncWith(signer, server);
  await assert.rejects(sync.check(), /checksum|bytes/);
  assert.equal(sync.staged(), null);
  assert.equal(store.active().version, '1.1.3544');
});

test('a web-bundle.json that is not the one the release signed is refused', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3552', NEW);
  // The listing is rewritten to vouch for the tampered file; only the signed hash catches it.
  server.served['/app/index.html'] = 'tampered';
  server.served['/api/desktop/web-bundle.json'] = String(
    server.served['/api/desktop/web-bundle.json'],
  ).replace(sha('n'), sha('tampered'));
  const { store, sync } = syncWith(signer, server);
  await assert.rejects(sync.check(), /web-bundle\.json does not match release 1\.1\.3552/);
  assert.equal(sync.staged(), null);
  assert.equal(store.active().version, '1.1.3544');
});

test('a release signed by any other key is refused', async () => {
  const server = await fakeServer(testSigner(), '1.1.3552', NEW);
  const { store, sync } = syncWith(testSigner(), server);
  await assert.rejects(sync.check(), /not signed by the Patch release key/);
  assert.equal(sync.staged(), null);
  assert.equal(store.active().version, '1.1.3544');
  assert.ok(!server.calls.some((p) => p.startsWith('/app/')));
});

test('a web-bundle.json for another version than the signed release is refused', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3552', NEW);
  const other = String(server.served['/api/desktop/web-bundle.json']).replace(
    '1.1.3552',
    '1.1.9999',
  );
  server.served['/api/desktop/web-bundle.json'] = other;
  Object.assign(
    server.served,
    Object.fromEntries(
      Object.entries(await signer.sign('1.1.3552', { 'web-bundle.json': other })).map(
        ([name, body]) => [`/api/desktop/${name}`, body],
      ),
    ),
  );
  const { sync } = syncWith(signer, server);
  await assert.rejects(sync.check(), /describes 1\.1\.9999, not release 1\.1\.3552/);
  assert.equal(sync.staged(), null);
});

test('a server with no release.json updates nothing, whatever its unsigned manifest lists', async () => {
  const signer = testSigner();
  const server = await fakeServer(signer, '1.1.3552', NEW);
  delete server.served['/api/desktop/release.json'];
  server.served['/api/web-bundle'] = JSON.stringify({
    ...(JSON.parse(listingOf('1.1.3552', NEW).toString()) as object),
    autoUpdate: true,
  });
  const { store, sync } = syncWith(signer, server);
  await assert.rejects(sync.check(), /answered 404 for release\.json.*cannot be verified/);
  assert.equal(sync.staged(), null);
  assert.equal(store.active().version, '1.1.3544');
  assert.ok(!server.calls.some((p) => p.startsWith('/app/')));
});

test('a server that cannot be reached is an error from the check, not "up to date"', async () => {
  const down = async (): Promise<Response> => {
    throw new Error('connect ECONNREFUSED');
  };
  const { sync } = syncWith(testSigner(), { fetchImpl: down });
  await assert.rejects(sync.check(), /ECONNREFUSED/);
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
