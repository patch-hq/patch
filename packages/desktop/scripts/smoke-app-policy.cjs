// Real-Electron proof that the screens still work under the policy the app
// serves them with (spec/05 § Desktop web bundle): a page at `patch://app`,
// under the app's Content-Security-Policy for a server on another origin, does
// everything the screens do, and is refused what the policy is there to refuse.
// Then the real screens (packages/web/dist) are loaded the same way against a
// stub server, and must reach their first screen with nothing refused.
// Hidden windows only.
//
// Usage: electron scripts/smoke-app-policy.cjs   (after `pnpm build` here and in packages/web)
// Exit 0 = every check passed.

const assert = require('node:assert/strict');
const http = require('node:http');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { WebSocketServer } = require('ws');

const dist = join(__dirname, '..', 'dist');
const { registerAppScheme, serveApp } = require(join(dist, 'web-bundle', 'app-protocol.js'));
const { APP_URL } = require(join(dist, 'web-bundle', 'app-scheme.js'));
const { BundleStore } = require(join(dist, 'web-bundle', 'store.js'));
const { appPolicy } = require(join(dist, 'first-run.cjs'));

registerAppScheme();
app.disableHardwareAcceleration();
app.dock?.hide();
app.setPath('userData', mkdtempSync(join(tmpdir(), 'patch-policy-smoke-')));

const jwt = `h.${Buffer.from(JSON.stringify({ surface_id: 's1', iat: 1000 })).toString('base64url')}.sig`;

const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
// The smallest WebAssembly module: the magic number and the version.
const WASM = '[0,97,115,109,1,0,0,0]';

/** A site: a picture, a script, a framed page and an API answer, each allowed from anywhere. */
function site(asked = []) {
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('access-control-allow-methods', '*');
    if (req.url === '/pixel.png') return res.setHeader('content-type', 'image/png').end(PIXEL);
    if (req.url === '/script.js')
      return res.setHeader('content-type', 'text/javascript').end('window.foreignScriptRan = true');
    if (req.url === '/page')
      return res
        .setHeader('content-type', 'text/html')
        .end('<script>parent.postMessage("framed", "*")</script>');
    res.setHeader('content-type', 'application/json').end('{"ok":true}');
  });
  new WebSocketServer({ server }).on('connection', (socket, req) => {
    asked.push(`WS ${req.url}`);
    socket.send('hello');
  });
  return new Promise((ready) =>
    server.listen(0, '127.0.0.1', () => ready(`http://127.0.0.1:${server.address().port}`)),
  );
}

/** What the page tries, each answered true (it worked) or false (it was refused). */
const page = (server, elsewhere) => `
const settle = (start) => new Promise((done) => start(() => done(true), () => done(false)));
const picture = (src) => settle((ok, no) => {
  const img = new Image();
  img.onload = ok; img.onerror = no; img.src = src;
});
const script = (src) => settle((ok, no) => {
  const s = document.createElement('script');
  s.onload = ok; s.onerror = no; s.src = src; document.head.append(s);
});
const said = (word, make) => settle((ok, no) => {
  const heard = (e) => { if (e.data === word) { removeEventListener('message', heard); ok(); } };
  addEventListener('message', heard);
  setTimeout(no, 3000);
  document.body.append(make());
});
const frame = (set) => () => {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts');
  set(f);
  return f;
};
const socket = (url) => settle((ok, no) => {
  const ws = new WebSocket(url);
  ws.onmessage = ok; ws.onerror = no;
});
window.results = (async () => ({
  ownWorker: await settle((ok, no) => {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = ok; w.onerror = no;
  }),
  wasm: await WebAssembly.compile(new Uint8Array(${WASM})).then(() => true, () => false),
  serverFetch: await fetch('${server}/api/x').then((r) => r.ok, () => false),
  serverSocket: await socket('${server.replace('http', 'ws')}/ws'),
  serverPicture: await picture('${server}/pixel.png'),
  dataPicture: await picture('data:image/png;base64,${PIXEL.toString('base64')}'),
  blobPicture: await picture(URL.createObjectURL(await (await fetch('${server}/pixel.png')).blob())),
  serverFrame: await said('framed', frame((f) => { f.src = '${server}/page'; })),
  srcdocFrameScript: await said('inline', frame((f) => {
    f.srcdoc = '<script>parent.postMessage("inline", "*")</' + 'script>';
  })),
  webview: await settle((ok, no) => {
    const view = document.createElement('webview');
    view.addEventListener('did-finish-load', ok);
    view.addEventListener('did-fail-load', no);
    setTimeout(no, 5000);
    view.src = '${elsewhere}/page';
    document.body.append(view);
  }),
  foreignPicture: await picture('${elsewhere}/pixel.png'),
  foreignScript: await script('${elsewhere}/script.js'),
  foreignFetch: await fetch('${elsewhere}/api/x').then((r) => r.ok, () => false),
  foreignFrame: await said('framed', frame((f) => { f.src = '${elsewhere}/page'; })),
  inlineScript: await settle((ok, no) => {
    const s = document.createElement('script');
    s.textContent = 'window.inlineRan = true';
    document.head.append(s);
    (window.inlineRan ? ok : no)();
  }),
}))();
`;

/** The app serves one set of screens for its whole life, so each run of this script checks one. */
const check = process.argv.includes('--real-screens') ? realScreens : probes;
app.whenReady().then(() =>
  check().then(
    () => app.exit(0),
    (err) => {
      console.error(err);
      app.exit(1);
    },
  ),
);

async function probes() {
  {
    const [server, elsewhere] = [await site(), await site()];
    const shipped = mkdtempSync(join(tmpdir(), 'patch-policy-web-'));
    mkdirSync(join(shipped, 'assets'));
    writeFileSync(
      join(shipped, 'index.html'),
      '<!doctype html><body><script type="module" src="/app/assets/main.js"></script>',
    );
    writeFileSync(join(shipped, 'version.json'), '{"version":"1.1.1"}');
    writeFileSync(join(shipped, 'assets', 'main.js'), page(server, elsewhere));
    writeFileSync(join(shipped, 'assets', 'worker.js'), 'postMessage("up")');
    serveApp(
      new BundleStore(mkdtempSync(join(tmpdir(), 'patch-policy-store-')), shipped),
      appPolicy(server),
    );

    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, webviewTag: true },
    });
    const refused = [];
    win.webContents.on('console-message', (event) => refused.push(event.message));
    await win.loadURL(APP_URL);
    const results = await win.webContents.executeJavaScript('window.results');
    console.log(JSON.stringify(results, null, 2));
    console.log(refused.join('\n'));
    assert.deepEqual(results, {
      ownWorker: true,
      wasm: true,
      serverFetch: true,
      serverSocket: true,
      serverPicture: true,
      dataPicture: true,
      blobPicture: true,
      serverFrame: true,
      srcdocFrameScript: false,
      webview: true,
      foreignPicture: false,
      foreignScript: false,
      foreignFetch: false,
      foreignFrame: false,
      inlineScript: false,
    });
  }
}

/** The real screens, as a signed-out app first shows them. */
async function realScreens() {
  {
    const asked = [];
    const stub = await site(asked);
    serveApp(
      new BundleStore(
        mkdtempSync(join(tmpdir(), 'patch-policy-store-')),
        join(__dirname, '..', '..', 'web', 'dist'),
      ),
      appPolicy(stub),
    );
    const violations = [];
    ipcMain.on('smoke:violation', (_e, violation) => violations.push(violation));
    const real = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        webviewTag: true,
        preload: join(__dirname, 'smoke-app-policy.preload.cjs'),
        additionalArguments: [`--smoke-server=${stub}`],
      },
    });
    const said = [];
    real.webContents.on('console-message', (event) => said.push(event.message));
    const firstScreen = `new Promise((done) => {
      const look = () => {
        const text = document.getElementById('root')?.innerText.trim() ?? '';
        if (text === '') return requestAnimationFrame(look);
        // One more second, for what the first screen goes on to load.
        setTimeout(() => done({
          path: location.pathname,
          text: document.getElementById('root').innerText.trim().slice(0, 200),
          fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family),
        }), 1000);
      };
      look();
    })`;
    await real.loadURL(APP_URL);
    const signedOut = await real.webContents.executeJavaScript(firstScreen);
    // With a sign-in to try, the page goes to its server. (This stub cannot check a sign-in, so the
    // page never opens its socket here; the probes run covers a socket to the server.)
    await real.webContents.executeJavaScript(
      `localStorage.setItem('patch.credential.v1', ${JSON.stringify(jwt)})`,
    );
    await real.loadURL(APP_URL);
    const deadline = Date.now() + 20_000;
    while (!asked.some((a) => a.startsWith('GET /api/'))) {
      assert.ok(Date.now() < deadline, `the page reached its server: ${JSON.stringify(asked)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    console.log(JSON.stringify({ signedOut, asked, violations, said }, null, 2));
    assert.deepEqual(violations, [], 'nothing the real screens load is refused');
    assert.deepEqual(
      said.filter((m) => /Content Security Policy/.test(m)),
      [],
      'no policy error in the console',
    );
  }
}
