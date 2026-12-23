// Real-Electron proof of the move to `patch://app` (spec/05 § Desktop web bundle):
// the window's origin used to be a loopback port, and browser storage belongs to
// an origin, so the first launch on the fixed origin must carry the sign-in over
// without carrying the chat-list copy.
//
// Sets up a "last used" loopback origin holding a sign-in, a device key, a feed
// position and a chat-list copy; stops listening on it, as a restarted app does;
// runs the carry; then reads what the app origin holds. Hidden windows only.
//
// Usage: electron scripts/smoke-origin-carry.cjs   (after `tsc -b`)
// Exit 0 = every check passed.

const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdirSync, mkdtempSync, writeFileSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { app, BrowserWindow } = require('electron');

const dist = join(__dirname, '..', 'dist', 'web-bundle');
const { registerAppScheme, serveApp } = require(join(dist, 'app-protocol.js'));
const { APP_ORIGIN } = require(join(dist, 'app-scheme.js'));
const { BundleStore } = require(join(dist, 'store.js'));
const { carrySignIn } = require(join(dist, 'origin-carry-electron.js'));
const { appPolicy } = require(join(dist, '..', 'first-run.cjs'));

registerAppScheme();
app.disableHardwareAcceleration();
// As the app does: closing the last (hidden) window must not quit it.
app.on('window-all-closed', () => undefined);
app.dock?.hide();
app.setPath('userData', mkdtempSync(join(tmpdir(), 'patch-carry-smoke-')));

const jwt = `h.${Buffer.from(JSON.stringify({ surface_id: 's1', iat: 1000 })).toString('base64url')}.sig`;

async function inPage(url, script) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL(url);
    return await win.webContents.executeJavaScript(script);
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  const checks = {};
  try {
    const shipped = mkdtempSync(join(tmpdir(), 'patch-carry-web-'));
    writeFileSync(join(shipped, 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(join(shipped, 'version.json'), '{"version":"1.1.1"}');
    serveApp(
      new BundleStore(mkdtempSync(join(tmpdir(), 'patch-carry-store-')), shipped),
      appPolicy('https://server.invalid'),
    );

    // The old window origin: a real loopback listener, used once, then gone.
    const old = http.createServer((_q, r) => r.end('<!doctype html><title>old</title>'));
    await new Promise((r) => old.listen(0, '127.0.0.1', r));
    const port = old.address().port;
    const oldOrigin = `http://127.0.0.1:${port}`;
    await inPage(
      `${oldOrigin}/app/`,
      `localStorage.setItem('patch.credential.v1', ${JSON.stringify(jwt)});
       localStorage.setItem('patch.devicePrivateKey.v1', 'the-device-key');
       localStorage.setItem('patch.deviceId', 'the-device-id');
       localStorage.setItem('patch.feedPos', '41');
       new Promise((ok, no) => {
         const open = indexedDB.open('patch-chatlist', 1);
         open.onupgradeneeded = () => open.result.createObjectStore('list');
         open.onsuccess = () => {
           const tx = open.result.transaction('list', 'readwrite');
           tx.objectStore('list').put([{ chatId: 'archived-since' }], 'chats');
           tx.oncomplete = () => ok(true);
           tx.onerror = () => no(tx.error);
         };
       })`,
    );
    await new Promise((r) => old.close(r));
    const portFile = join(app.getPath('userData'), 'web-bundle', 'port.json');
    mkdirSync(join(app.getPath('userData'), 'web-bundle'), { recursive: true });
    writeFileSync(portFile, JSON.stringify({ port }));

    const here = () =>
      inPage(
        `${APP_ORIGIN}/carry`,
        `new Promise((ok) => {
           const read = {
             credential: localStorage.getItem('patch.credential.v1'),
             key: localStorage.getItem('patch.devicePrivateKey.v1'),
             deviceId: localStorage.getItem('patch.deviceId'),
             feedPos: localStorage.getItem('patch.feedPos'),
             chatCopy: null,
           };
           const open = indexedDB.open('patch-chatlist', 1);
           open.onupgradeneeded = () => open.result.createObjectStore('list');
           open.onsuccess = () => {
             const get = open.result.transaction('list').objectStore('list').get('chats');
             get.onsuccess = () => ok({ ...read, chatCopy: get.result ?? null });
           };
         })`,
      );
    const before = await here();
    checks.startsSignedOut = before.credential === null && before.key === null;

    const said = [];
    await carrySignIn({
      candidates: ['https://server.invalid'],
      portFile,
      log: (m) => said.push(m),
    });
    const after = await here();
    assert.equal(after.credential, jwt, 'the sign-in is carried');
    assert.equal(after.key, 'the-device-key', 'the device key is carried');
    assert.equal(after.deviceId, 'the-device-id', 'the device id is carried');
    assert.equal(after.feedPos, null, 'the feed position is not carried');
    assert.equal(after.chatCopy, null, 'the chat-list copy is not carried');
    assert.equal(existsSync(portFile), false, 'the old port record is gone once settled');
    assert.match(said.join('\n'), new RegExp(`carried the sign-in from ${oldOrigin}`));
    checks.carried = true;

    // A second launch finds the key already here and leaves it alone.
    const again = [];
    await carrySignIn({ candidates: [], portFile, log: (m) => again.push(m) });
    assert.equal((await here()).key, 'the-device-key');
    assert.deepEqual(again, [], 'a settled move says nothing and reads nothing');
    checks.settled = true;

    // Nothing to carry: the origin stays empty, and the sign-in screen is what shows.
    const next = BrowserWindow.getAllWindows().length;
    assert.equal(next, 0, 'no window is left behind');
    console.log(`ORIGIN_CARRY_RESULT ${JSON.stringify(checks)}`);
    app.exit(0);
  } catch (e) {
    console.error(`ORIGIN_CARRY_FAILED ${e.stack}`);
    app.exit(1);
  }
});
