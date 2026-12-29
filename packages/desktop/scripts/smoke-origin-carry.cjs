// Real-Electron proof that the sign-in leaves page storage for the key store
// (spec/10 § On the desktop): the device key is the same one afterwards, what is
// not a sign-in is still there, and no file in the app's folder holds the
// credential or the key any more. It uses this computer's own key store, under a
// name of its own.
//
//   electron scripts/smoke-origin-carry.cjs app     signed in under patch://app, as today's apps are
//   electron scripts/smoke-origin-carry.cjs cut     the same, cut short after the clear, then launched again
//   electron scripts/smoke-origin-carry.cjs older   signed in under the loopback origin from before that
//
// Hidden windows only. `pnpm smoke:carry` runs all three. Exit 0 = every check passed.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const http = require('node:http');
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { app, BrowserWindow, safeStorage, session } = require('electron');

const dist = join(__dirname, '..', 'dist');
const { registerAppScheme, serveApp } = require(join(dist, 'web-bundle', 'app-protocol.js'));
const { APP_ORIGIN } = require(join(dist, 'web-bundle', 'app-scheme.js'));
const { BundleStore } = require(join(dist, 'web-bundle', 'store.js'));
const { settleSignIn } = require(join(dist, 'web-bundle', 'origin-carry-electron.js'));
const { osKeyStore } = require(join(dist, 'key-store.js'));
const { isSeed } = require(join(dist, 'device-key.js'));

const scenario = process.argv.at(-1);
if (!['app', 'cut', 'older'].includes(scenario)) {
  console.error('usage: smoke-origin-carry.cjs app|cut|older');
  process.exit(64);
}

registerAppScheme();
app.disableHardwareAcceleration();
// As the app does: closing the last (hidden) window must not quit it.
app.on('window-all-closed', () => undefined);
app.dock?.hide();
app.setPath('userData', mkdtempSync(join(tmpdir(), 'patch-carry-smoke-')));
const NAME = `Patch carry smoke ${scenario}`;
app.setName(NAME);

const jwt = `h.${Buffer.from(JSON.stringify({ surface_id: 's1', iat: 1000 })).toString('base64url')}.${randomBytes(32).toString('base64url')}`;
const seed = randomBytes(32).toString('base64url');

async function inPage(url, script) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL(url);
    return await win.webContents.executeJavaScript(script);
  } finally {
    win.destroy();
  }
}

/** The files under `dir` whose bytes hold any of `secrets`, in either encoding page storage uses. */
function filesHolding(dir, secrets) {
  const forms = secrets.flatMap((s) => [Buffer.from(s), Buffer.from(s, 'utf16le')]);
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((f) => forms.some((form) => readFileSync(f).includes(form)));
}

app.whenReady().then(async () => {
  let failed = null;
  try {
    const userData = app.getPath('userData');
    const shipped = mkdtempSync(join(tmpdir(), 'patch-carry-web-'));
    writeFileSync(join(shipped, 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(join(shipped, 'version.json'), '{"version":"1.1.1"}');
    serveApp(
      new BundleStore(mkdtempSync(join(tmpdir(), 'patch-carry-store-')), shipped),
      "default-src 'self'",
    );

    const signedIn = `localStorage.setItem('patch.credential.v1', ${JSON.stringify(jwt)});
      localStorage.setItem('patch.devicePrivateKey.v1', ${JSON.stringify(seed)});
      localStorage.setItem('patch.deviceId', 'the-device-id');
      localStorage.setItem('patch.feedPos', '41');
      localStorage.setItem('a draft', '"words" not yet </sent>');
      true`;
    mkdirSync(join(userData, 'web-bundle'), { recursive: true });
    const portFile = join(userData, 'web-bundle', 'port.json');
    if (scenario === 'older') {
      // A real loopback listener, used once, then gone, as a restarted app's is.
      const old = http.createServer((_q, r) => r.end('<!doctype html><title>old</title>'));
      await new Promise((r) => old.listen(0, '127.0.0.1', r));
      const { port } = old.address();
      await inPage(`http://127.0.0.1:${port}/app/`, signedIn);
      await new Promise((r) => old.close(r));
      writeFileSync(portFile, JSON.stringify({ port }));
    } else {
      await inPage(`${APP_ORIGIN}/carry`, signedIn);
    }
    session.defaultSession.flushStorageData();
    await new Promise((r) => setTimeout(r, 1500));
    assert.notDeepEqual(filesHolding(userData, [seed]), [], 'the key starts out readable on disk');

    const said = [];
    const keyStore = osKeyStore(safeStorage, process.platform);
    const opts = {
      candidates: ['https://server.invalid'],
      portFile,
      keyFile: join(userData, 'k'),
      heldFile: join(userData, 'held'),
      keyStore,
      log: (m) => said.push(m),
    };
    if (scenario === 'cut') {
      const clear = session.defaultSession.clearStorageData;
      session.defaultSession.clearStorageData = async function (...args) {
        await clear.apply(this, args);
        throw new Error('cut short');
      };
      await assert.rejects(settleSignIn(opts), /cut short/);
      session.defaultSession.clearStorageData = clear;
    }
    await settleSignIn(opts);

    const sealed = readFileSync(opts.keyFile, 'utf8');
    assert.equal(keyStore.open(sealed, opts.keyFile), seed, 'the device key is the same one');
    assert.ok(isSeed(seed));
    const here = () =>
      inPage(`${APP_ORIGIN}/carry`, 'Object.fromEntries(Object.entries(localStorage))');
    const kept =
      scenario === 'older'
        ? { 'patch.deviceId': 'the-device-id' }
        : {
            'patch.deviceId': 'the-device-id',
            'patch.feedPos': '41',
            'a draft': '"words" not yet </sent>',
          };
    assert.deepEqual(await here(), kept, 'what is not a sign-in stays, and no sign-in does');
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(filesHolding(userData, [seed, jwt]), [], 'neither secret is readable on disk');
    assert.equal(existsSync(opts.heldFile), false);
    assert.equal(existsSync(portFile), false, 'the old port record is gone');

    // The next launch finds it settled.
    said.length = 0;
    await settleSignIn(opts);
    assert.equal(readFileSync(opts.keyFile, 'utf8'), sealed);
    assert.deepEqual(said, []);
    assert.equal(BrowserWindow.getAllWindows().length, 0, 'no window is left behind');
    console.log(`ORIGIN_CARRY_OK ${scenario}`);
  } catch (e) {
    failed = e;
    console.error(`ORIGIN_CARRY_FAILED ${scenario} ${e.stack}`);
  }
  if (process.platform === 'darwin') {
    execFileSync('security', ['delete-generic-password', '-s', `${NAME} Safe Storage`], {
      stdio: 'ignore',
    });
  }
  app.exit(failed ? 1 : 0);
});
