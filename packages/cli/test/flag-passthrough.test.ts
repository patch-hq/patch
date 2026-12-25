// Flag pass-through (spec/13 ## Flag pass-through): `--model` and
// `--dangerously-skip-permissions` on `chats spawn` (and the TUI launch) must
// translate into the host spawn RPC's SDK query() options — NOT be rejected
// as unknown options, and NOT be silently dropped. An unknown/unmappable flag
// must still error clearly.
//
// We back REST with a body-capturing http.Server and assert the POST /api/chats
// body.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server, type IncomingMessage } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCli } from './helpers/runCli.js';

interface Captured {
  body: Record<string, unknown>;
}

function withBodyCapturingServer<T>(
  responder: (req: { url: string; method: string }) => { status: number; body: unknown },
  fn: (env: NodeJS.ProcessEnv, captured: Captured) => T | Promise<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const captured: Captured = { body: {} };
    const server: Server = createServer((req: IncomingMessage, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      req.on('end', () => {
        if (req.method === 'POST' && raw) {
          try {
            captured.body = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            /* leave empty */
          }
        }
        const out = responder({ url: req.url ?? '/', method: req.method ?? 'GET' });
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
      const url = `http://127.0.0.1:${addr.port}`;
      const dir = mkdtempSync(join(tmpdir(), 'patch-cli-flag-'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'credential.jwt'), 'aGVhZA.e30.c2ln\n', { mode: 0o600 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATCH_HOME: dir,
        PATCH_SERVER_URL: url,
      };
      delete env['PATCH_HOST_SOCKET'];
      Promise.resolve(fn(env, captured))
        .then((r) =>
          server.close(() => (rmSync(dir, { recursive: true, force: true }), resolve(r))),
        )
        .catch((e) =>
          server.close(() => (rmSync(dir, { recursive: true, force: true }), reject(e))),
        );
    });
  });
}

test('chats spawn --model: translates into spawn body model', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats' && req.method === 'POST'
        ? { status: 202, body: { chatId: 'c1', status: 'pending' } }
        : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(['chats', 'spawn', '/tmp/x', '--model', 'opus', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal(captured.body['model'], 'opus');
    },
  );
});

test('chats spawn --dangerously-skip-permissions: translates into permissionMode', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats' && req.method === 'POST'
        ? { status: 202, body: { chatId: 'c1', status: 'pending' } }
        : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(
        ['chats', 'spawn', '/tmp/x', '--dangerously-skip-permissions', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal(captured.body['permissionMode'], 'bypassPermissions');
    },
  );
});

test('chats spawn --model + --dangerously-skip-permissions: both translate', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats' && req.method === 'POST'
        ? { status: 202, body: { chatId: 'c1', status: 'pending' } }
        : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(
        [
          'chats',
          'spawn',
          '/tmp/x',
          '--model',
          'sonnet',
          '--dangerously-skip-permissions',
          '--json',
        ],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal(captured.body['model'], 'sonnet');
      assert.equal(captured.body['permissionMode'], 'bypassPermissions');
    },
  );
});

test('chats spawn: named flags are accepted (not rejected as unknown options)', async () => {
  await withBodyCapturingServer(
    () => ({ status: 202, body: { chatId: 'c1', status: 'pending' } }),
    async (env) => {
      const r = await runCli(
        ['chats', 'spawn', '/tmp/x', '--model', 'opus', '--dangerously-skip-permissions', '--json'],
        env,
      );
      assert.equal(r.code, 0, `should not error; stderr=${r.stderr}`);
      assert.doesNotMatch(r.stderr, /unknown option/);
    },
  );
});

test('chats spawn: an unknown/unmappable flag errors clearly', async () => {
  await withBodyCapturingServer(
    () => ({ status: 202, body: { chatId: 'c1' } }),
    async (env) => {
      const r = await runCli(['chats', 'spawn', '/tmp/x', '--no-such-flag', '--json'], env);
      assert.notEqual(r.code, 0);
      assert.match(r.stderr, /unknown option/);
    },
  );
});

const ID = '01M3N32N9T7V75JCV7XHY9NRHM';

test('chats hide: posts hidden: true to the REST hide route; --show posts false', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats?archived=include'
        ? { status: 200, body: { chats: [{ chatId: ID }] } }
        : req.url === `/api/chats/${ID}/hide` && req.method === 'POST'
          ? { status: 200, body: { ok: true } }
          : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(['chats', 'hide', ID, '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.deepEqual(captured.body, { hidden: true });
      const s = await runCli(['chats', 'hide', ID, '--show', '--json'], env);
      assert.equal(s.code, 0, `stderr=${s.stderr}`);
      assert.deepEqual(captured.body, { hidden: false });
    },
  );
});

test('chats rename and pin: post to the REST routes', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats?archived=include'
        ? { status: 200, body: { chats: [{ chatId: ID }] } }
        : req.method === 'POST' &&
            (req.url === `/api/chats/${ID}/rename` || req.url === `/api/chats/${ID}/pin`)
          ? { status: 200, body: { ok: true } }
          : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(['chats', 'rename', ID, 'New name', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.deepEqual(captured.body, { name: 'New name' });
      const p = await runCli(['chats', 'pin', ID, '--json'], env);
      assert.equal(p.code, 0, `stderr=${p.stderr}`);
      assert.deepEqual(captured.body, { pinned: true });
    },
  );
});

test('chats spawn --hidden over REST is refused, not ignored', async () => {
  await withBodyCapturingServer(
    () => ({ status: 202, body: { chatId: 'c1', status: 'pending' } }),
    async (env) => {
      const r = await runCli(['chats', 'spawn', '/tmp/x', '--hidden', '--json'], env);
      assert.notEqual(r.code, 0);
      assert.match(r.stderr + r.stdout, /--hidden needs the host socket/);
    },
  );
});

test('chats spawn .: resolves a relative folder against the CLI cwd before sending', async () => {
  await withBodyCapturingServer(
    (req) =>
      req.url === '/api/chats' && req.method === 'POST'
        ? { status: 202, body: { chatId: 'c1', status: 'pending' } }
        : { status: 404, body: { error: 'not found' } },
    async (env, captured) => {
      const r = await runCli(['chats', 'spawn', '.', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal(captured.body['folder'], process.cwd());
    },
  );
});
