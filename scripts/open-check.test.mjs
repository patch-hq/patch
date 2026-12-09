// The post-install open check (packages/server/release/open-check.mjs): which
// entrances it loads, and — in a real headless browser — that it tells a page
// that mounts from one that stays blank.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  entrances,
  localTarget,
  checkEntrances,
  CREDENTIAL_KEY,
} from '../packages/server/release/open-check.mjs';

test('entrances: the public URL first, then the extras, deduplicated', () => {
  assert.deepEqual(
    entrances({
      PATCH_PUBLIC_URL: 'https://a.example/',
      PATCH_OPEN_CHECK_URLS: 'http://100.1.1.1:8443, https://a.example',
    }),
    ['https://a.example', 'http://100.1.1.1:8443'],
  );
  assert.deepEqual(entrances({}), []);
  assert.throws(() => entrances({ PATCH_OPEN_CHECK_URLS: 'tailnet-host' }), /not an http\(s\) URL/);
});

test('localTarget: the socket if there is one, else loopback for a wildcard bind', () => {
  assert.deepEqual(localTarget({ PATCH_SOCKET: '/run/p.sock' }), { socketPath: '/run/p.sock' });
  assert.deepEqual(localTarget({ HOST: '0.0.0.0', PORT: '3970' }), {
    host: '127.0.0.1',
    port: 3970,
  });
  assert.deepEqual(localTarget({ HOST: '10.0.0.5', PORT: '3970' }), {
    host: '10.0.0.5',
    port: 3970,
  });
});

async function serve(handler) {
  const srv = createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}` };
}

const page = (script) => `<!doctype html><div id="root"></div><script>${script}</script>`;

test('a real browser: mounted passes, blank fails with the reason, bad status fails', async () => {
  const { chromium } = await import('playwright');
  const good = await serve((req, res) => {
    res.setHeader('content-type', 'text/html');
    // Mounts only when signed in, as the real app does.
    res.end(
      page(
        `if (localStorage.getItem(${JSON.stringify(CREDENTIAL_KEY)}) === 'jwt') document.getElementById('root').append(document.createElement('main'))`,
      ),
    );
  });
  const blank = await serve((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(page(`throw new Error('shell and server disagree')`));
  });
  const gone = await serve((req, res) => {
    res.statusCode = 502;
    res.end('bad gateway');
  });
  try {
    const results = await checkEntrances({
      urls: [good.url, blank.url, gone.url],
      credential: 'jwt',
      launch: () => chromium.launch(),
      timeoutMs: 3000,
    });
    assert.equal(results[0].ok, true);
    assert.equal(results[1].ok, false);
    assert.match(results[1].reason, /#root never mounted.*shell and server disagree/);
    assert.equal(results[2].ok, false);
    assert.match(results[2].reason, /answered 502/);
  } finally {
    for (const s of [good, blank, gone]) s.srv.close();
  }
});

test('an unreachable entrance is a failure, not a skip', async () => {
  const { chromium } = await import('playwright');
  const [r] = await checkEntrances({
    urls: ['http://127.0.0.1:9'],
    credential: 'jwt',
    launch: () => chromium.launch(),
    timeoutMs: 2000,
  });
  assert.equal(r.ok, false);
});

test('the script end to end: signs in locally, loads the entrance, exit 0 when it mounts, 1 when blank', async () => {
  const { spawn } = await import('node:child_process');
  const { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const { createRequire } = await import('node:module');
  const pw = dirname(
    createRequire(import.meta.url).resolve('playwright/package.json', {
      paths: [join(import.meta.dirname, '../packages/server')],
    }),
  );

  const root = mkdtempSync(join(tmpdir(), 'open-check-'));
  const rel = join(root, 'rel');
  mkdirSync(join(rel, 'server/node_modules'), { recursive: true });
  symlinkSync(pw, join(rel, 'server/node_modules/playwright'));
  cpSync(
    join(import.meta.dirname, '../packages/server/release/open-check.mjs'),
    join(rel, 'open-check.mjs'),
  );
  mkdirSync(join(root, 'home/data'), { recursive: true });
  writeFileSync(join(root, 'home/data/local-admin.token'), 'secret\n');

  let mounts = true;
  const { srv, url } = await serve((req, res) => {
    if (req.method === 'POST' && req.url === '/api/auth/local/credential') {
      if (req.headers['x-patch-local-admin'] !== 'secret') {
        res.statusCode = 401;
        return res.end('no');
      }
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ credential: 'jwt' }));
    }
    res.setHeader('content-type', 'text/html');
    res.end(
      page(mounts ? `document.getElementById('root').append(document.createElement('main'))` : ''),
    );
  });
  const run = () =>
    new Promise((resolve) => {
      const p = spawn('node', [join(rel, 'open-check.mjs'), '--home', join(root, 'home')], {
        env: {
          ...process.env,
          PATCH_PUBLIC_URL: url,
          HOST: '127.0.0.1',
          PORT: String(srv.address().port),
        },
      });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });
  try {
    const ok = await run();
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /opens\s+http/);
    mounts = false;
    const bad = await run();
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /BLANK/);
  } finally {
    srv.close();
  }
});
