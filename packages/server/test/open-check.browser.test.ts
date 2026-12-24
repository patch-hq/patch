// scripts/open-check.mjs, run as CI runs it, against pages served locally in a real headless
// browser: it must pass only for a page where the signed-in app shows, and say why otherwise.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test } from 'vitest';

const script = join(import.meta.dirname, '../../../scripts/open-check.mjs');

// The home CI would have: a local-admin token, and the release's own playwright in current/.
const root = mkdtempSync(join(tmpdir(), 'open-check-'));
const home = join(root, 'home');
mkdirSync(join(home, 'data'), { recursive: true });
mkdirSync(join(home, 'current/server/node_modules'), { recursive: true });
writeFileSync(join(home, 'data/local-admin.token'), 'secret\n');
const playwright = dirname(createRequire(import.meta.url).resolve('playwright/package.json'));
symlinkSync(playwright, join(home, 'current/server/node_modules/playwright'));

// The seed file update-proof.mjs leaves: the chat the app must list.
const CHAT = 'chat-1234';
const seed = join(root, 'seed.json');
writeFileSync(seed, JSON.stringify({ chatId: CHAT }));

// index.html's splash is in #root before any script runs; `script` is what the page then does.
const page = (script: string) =>
  `<!doctype html><div id="root"><div id="boot">Loading Patch…</div></div><script>${script}</script>`;
// What only a signed-in browser gets: the shell at once, and the chat list a moment later, as it
// arrives once the app has read its data.
const shell = (after = '') => `
  const root = document.getElementById('root');
  if (localStorage.getItem('patch.credential.v1') === 'jwt') {
    root.replaceChildren(Object.assign(document.createElement('nav'), { textContent: 'Settings' }),
      Object.assign(document.createElement('main'), { textContent: 'New chat' }));
    ${after}
  }`;
const listChat = `setTimeout(() => {
  const row = Object.assign(document.createElement('a'), { href: '/app/chat/${CHAT}', textContent: 'update proof' });
  document.querySelector('nav').append(row);
}, 300);`;
const app = shell(listChat);
const errorPage = `document.getElementById('root').innerHTML =
  '<nav>Settings</nav><main role="alert"><h2>Something broke</h2></main>';`;

const servers: Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));
async function serve(html: string, { status = 200, credentialStatus = 200 } = {}) {
  const server = createServer((req, res) => {
    if (req.url === '/api/auth/local/credential') {
      res.statusCode = req.headers['x-patch-local-admin'] === 'secret' ? credentialStatus : 401;
      return void res.end(JSON.stringify({ credential: 'jwt' }));
    }
    res.statusCode = status;
    res.setHeader('content-type', 'text/html');
    res.end(html);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function run(url: string, path = script, serverHome = home) {
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn('node', [
      path,
      '--home',
      serverHome,
      '--url',
      url,
      '--seed',
      seed,
      '--timeout',
      '3000',
    ]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
}

test('the signed-in app showing is what passes', async () => {
  const r = await run(await serve(page(app)));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /The app opens/);
});

// A fresh install keeps the secret only sealed: its release's own command prints it.
test('with no plain secret file it asks the installed release for the secret', async () => {
  const sealed = join(root, 'sealed-home');
  mkdirSync(join(sealed, 'current/server/node_modules'), { recursive: true });
  symlinkSync(playwright, join(sealed, 'current/server/node_modules/playwright'));
  writeFileSync(
    join(sealed, 'current/patch-server'),
    '#!/bin/sh\n[ "$1" = local-secret ] && [ "$PATCH_SERVER_HOME" = "' +
      sealed +
      '" ] && echo secret\n',
    { mode: 0o755 },
  );
  const r = await run(await serve(page(app)), script, sealed);
  assert.equal(r.code, 0, r.out);
});

test('it works when started through a symlink', async () => {
  const link = join(root, 'link.mjs');
  symlinkSync(script, link);
  const r = await run(await serve(page(app)), link);
  assert.equal(r.code, 0, r.out);
});

const failures: [string, string, RegExp][] = [
  ['only the loading splash', page(''), /no navigation, main pane and seeded chat.*Loading Patch/],
  [
    'a shell whose chat list never shows the seeded chat',
    page(shell()),
    /no navigation, main pane and seeded chat/,
  ],
  [
    'a shell that renders and then throws',
    page(
      shell(`setTimeout(() => { throw new Error('crashed after the shell'); }, 100); ${listChat}`),
    ),
    /uncaught error: crashed after the shell/,
  ],
  [
    'a shell that renders and is then replaced by the error page',
    page(shell(`setTimeout(() => { ${errorPage} }, 100); ${listChat}`)),
    /error page: Something broke/,
  ],
  [
    'an error before anything renders',
    page(`throw new Error('main.tsx threw')`),
    /uncaught error: main.tsx threw/,
  ],
  ['an unhandled rejection', page(`Promise.reject(new Error('lost'))`), /uncaught error: lost/],
  [
    'the error boundary screen, which replaces the splash too',
    page(errorPage),
    /error page: Something broke/,
  ],
];
for (const [what, html, why] of failures) {
  test(`${what} fails with the reason`, async () => {
    const r = await run(await serve(html));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /The app did not open/);
    assert.match(r.out, why);
  });
}

test('a bad status, a refused sign-in and an unreachable server fail', async () => {
  assert.match((await run(await serve(page(app), { status: 502 }))).out, /answered 502/);
  const refused = await run(await serve(page(app), { credentialStatus: 403 }));
  assert.equal(refused.code, 1);
  assert.match(refused.out, /signing in locally answered 403/);
  const down = await run('http://127.0.0.1:9');
  assert.equal(down.code, 1);
  assert.match(down.out, /The app did not open/);
});
