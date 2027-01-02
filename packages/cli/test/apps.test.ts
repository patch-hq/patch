// `patch apps *` against a server (spec/01 § App items, spec/17-cli.md). Same real-http-server harness as commands.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCli } from './helpers/runCli.js';

function withSetup<T>(
  routes: (req: { url: string; method: string; body: unknown }) => {
    status: number;
    body: unknown;
  },
  fn: (env: NodeJS.ProcessEnv) => T | Promise<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw.length > 0 ? (JSON.parse(raw) as unknown) : undefined;
        const out = routes({ url: req.url ?? '/', method: req.method ?? 'GET', body });
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.body));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        reject(new Error('no addr'));
        return;
      }
      const dir = mkdtempSync(join(tmpdir(), 'patch-cli-apps-'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'credential.jwt'), 'aGVhZA.e30.c2ln\n', { mode: 0o600 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATCH_HOME: dir,
        PATCH_SERVER_URL: `http://127.0.0.1:${addr.port}`,
      };
      delete env['PATCH_HOST_SOCKET'];
      Promise.resolve(fn(env))
        .then((r) => {
          server.close(() => {
            rmSync(dir, { recursive: true, force: true });
            resolve(r);
          });
        })
        .catch((e) => {
          server.close(() => {
            rmSync(dir, { recursive: true, force: true });
            reject(e);
          });
        });
    });
  });
}

test('connect prints the key and nothing else; remove asks first', async () => {
  const seen: Array<[string, string, unknown]> = [];
  const shown = {
    id: 'a1',
    name: 'To do',
    createdAt: 1,
    items: 1,
    sendsAsUser: true,
    startsChats: true,
    usesA2a: true,
  };
  await withSetup(
    ({ url, method, body }) => {
      seen.push([method, url, body]);
      if (method === 'POST') return { status: 200, body: { app: shown, key: 'patchapp_k' } };
      return { status: 200, body: method === 'GET' ? { apps: [shown] } : { ok: true } };
    },
    async (env) => {
      const made = await runCli(
        [
          'apps',
          'connect',
          'To do',
          '--update-url',
          'https://x.test/u',
          '--sends-as-user',
          '--starts-chats',
          '--uses-a2a',
        ],
        env,
      );
      assert.equal(made.stdout.trim(), 'patchapp_k');
      const listed = await runCli(['apps', 'list'], env);
      assert.match(
        listed.stdout,
        /a1 {2}To do {2}1 item {2}sends as you {2}starts chats {2}reads over A2A\n/,
      );
      assert.notEqual((await runCli(['apps', 'remove', 'a1'], env)).code, 0);
      assert.equal((await runCli(['apps', 'remove', 'a1', '--yes'], env)).code, 0);
    },
  );
  assert.deepEqual(seen, [
    [
      'POST',
      '/api/apps',
      {
        name: 'To do',
        updateUrl: 'https://x.test/u',
        sendsAsUser: true,
        startsChats: true,
        usesA2a: true,
      },
    ],
    ['GET', '/api/apps', undefined],
    ['DELETE', '/api/apps/a1', undefined],
  ]);
});
