// The post-install open check (release/open-check.mjs) in a real headless
// browser: it tells a page that mounts from one that stays blank, and the whole
// script signs in locally first.
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
// @ts-expect-error plain .mjs shipped in the release
import { checkEntrances, CREDENTIAL_KEY } from '../release/open-check.mjs';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function serve(handler: Handler) {
  const srv = createServer(handler);
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`,
    port: (srv.address() as { port: number }).port,
  };
}

const page = (script: string) => `<!doctype html><div id="root"></div><script>${script}</script>`;
const html = (res: ServerResponse, body: string) => {
  res.setHeader('content-type', 'text/html');
  res.end(body);
};

describe('open check (browser)', () => {
  it('mounted passes, blank fails with the reason, a bad status fails', async () => {
    // Mounts only when signed in, as the real app does.
    const good = await serve((_q, res) =>
      html(
        res,
        page(
          `if (localStorage.getItem(${JSON.stringify(CREDENTIAL_KEY)}) === 'jwt') document.getElementById('root').append(document.createElement('main'))`,
        ),
      ),
    );
    const blank = await serve((_q, res) =>
      html(res, page(`throw new Error('shell and server disagree')`)),
    );
    const gone = await serve((_q, res) => {
      res.statusCode = 502;
      res.end('bad gateway');
    });
    const results = await checkEntrances({
      urls: [good.url, blank.url, gone.url],
      credential: 'jwt',
      launch: () => chromium.launch(),
      timeoutMs: 1500,
      retryDelayMs: 1,
    });
    expect(results[0].ok).toBe(true);
    expect(results[1].ok).toBe(false);
    expect(results[1].reason).toMatch(/#root never mounted.*shell and server disagree/);
    expect(results[2].ok).toBe(false);
    expect(results[2].reason).toMatch(/answered 502/);
  }, 30_000);

  it('an unreachable entrance is a failure, not a skip', async () => {
    const [r] = await checkEntrances({
      urls: ['http://127.0.0.1:9'],
      credential: 'jwt',
      launch: () => chromium.launch(),
      timeoutMs: 2000,
      retryDelayMs: 1,
    });
    expect(r.ok).toBe(false);
  });

  it('an entrance that times out once just after a restart, then loads, passes', async () => {
    let hits = 0;
    const slow = await serve((_q, res) => {
      if (hits++ === 0) {
        // Never answers: the first load hits the page timeout.
        setTimeout(() => res.destroy(), 3000).unref();
        return;
      }
      html(res, page(`document.getElementById('root').append(document.createElement('main'))`));
    });
    const [r] = await checkEntrances({
      urls: [slow.url],
      credential: 'jwt',
      launch: () => chromium.launch(),
      timeoutMs: 1000,
      retryDelayMs: 1,
    });
    expect(r.ok).toBe(true);
    expect(hits).toBe(2);
  });

  it('the script signs in locally, loads the entrance, exits 0 when it mounts and 1 when blank', async () => {
    const pw = dirname(createRequire(import.meta.url).resolve('playwright/package.json'));
    const root = mkdtempSync(join(tmpdir(), 'open-check-'));
    const rel = join(root, 'rel');
    mkdirSync(join(rel, 'server/node_modules'), { recursive: true });
    symlinkSync(pw, join(rel, 'server/node_modules/playwright'));
    cpSync(join(__dirname, '../release/open-check.mjs'), join(rel, 'open-check.mjs'));
    mkdirSync(join(root, 'home/data'), { recursive: true });
    writeFileSync(join(root, 'home/data/local-admin.token'), 'secret\n');

    let mounts = true;
    const { url, port } = await serve((req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/local/credential') {
        if (req.headers['x-patch-local-admin'] !== 'secret') {
          res.statusCode = 401;
          return void res.end('no');
        }
        res.setHeader('content-type', 'application/json');
        return void res.end(JSON.stringify({ credential: 'jwt' }));
      }
      html(
        res,
        page(
          mounts ? `document.getElementById('root').append(document.createElement('main'))` : '',
        ),
      );
    });
    const run = () =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const p = spawn('node', [join(rel, 'open-check.mjs'), '--home', join(root, 'home')], {
          env: { ...process.env, PATCH_PUBLIC_URL: url, HOST: '127.0.0.1', PORT: String(port) },
        });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => resolve({ code, out }));
      });
    const ok = await run();
    expect(ok.code, ok.out).toBe(0);
    expect(ok.out).toMatch(/opens\s+http/);
    mounts = false;
    const bad = await run();
    expect(bad.code, bad.out).toBe(1);
    expect(bad.out).toMatch(/BLANK/);
  }, 120_000);
});
