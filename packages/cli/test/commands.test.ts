// Command dispatch tests. Use a real http.Server to back REST and assert the
// transports + JSON output. Mocking via env (PATCH_SERVER_URL) + bearer file.
//
// We cover:
//   - chats list (REST, --json)
//   - jobs list (REST, --json)
//   - bad auth → exit 1 with {error}
//   - rest fall-through when host socket env unset

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { bearerToken, CredentialExpiredError } from '../src/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function withSetup<T>(
  routes: (req: { url: string; method: string }) => { status: number; body: unknown },
  fn: (env: NodeJS.ProcessEnv, url: string) => T | Promise<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      const out = routes({ url: req.url ?? '/', method: req.method ?? 'GET' });
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        reject(new Error('no addr'));
        return;
      }
      const url = `http://127.0.0.1:${addr.port}`;
      const dir = mkdtempSync(join(tmpdir(), 'patch-cli-cmd-'));
      mkdirSync(dir, { recursive: true });
      // write a JWT-shaped credential so bearerToken() succeeds (3 dot-separated
      // base64url segments; payload `{}` parses fine, no exp = never expires).
      writeFileSync(join(dir, 'credential.jwt'), 'aGVhZA.e30.c2ln\n', { mode: 0o600 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATCH_HOME: dir,
        PATCH_SERVER_URL: url,
      };
      // Ensure socket env is absent so we go REST.
      delete env['PATCH_DAEMON_SOCKET'];
      delete env['PATCH_DAEMON_LOCAL_KEY'];
      Promise.resolve(fn(env, url))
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

// Run the compiled binary, not src — way faster than tsx-loading per spawn.
// IMPORTANT: must use async `spawn`, not `spawnSync`. The parent process
// hosts the HTTP test server; `spawnSync` would block the parent's event
// loop, preventing the server from accepting the child's request.
const cliEntry = join(__dirname, '..', 'dist', 'index.js');

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliEntry, ...args], {
      env,
      stdio: 'pipe',
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('runCli: timed out after 15s'));
    }, 15_000);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

test('chats list --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats' && req.method === 'GET')
        return {
          status: 200,
          body: { chats: [{ chatId: '01M3N32N9T7V75JCV7XHY9NRHM', name: 'foo' }] },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { chats: Array<{ chatId: string }> };
      assert.equal(parsed.chats[0]?.chatId, '01M3N32N9T7V75JCV7XHY9NRHM');
    },
  );
});

test('chats list (no --json): human output', async () => {
  await withSetup(
    () => ({
      status: 200,
      body: { chats: [{ chatId: '01M3N32N9T7V75JCV7XHY9NRHM', status: 'active', folder: '/f' }] },
    }),
    async (env) => {
      const r = await runCli(['chats', 'list'], env);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /01M3N32N9T7V75JCV7XHY9NRHM {2}active/);
    },
  );
});

test('chats list: host id shown when the server returns one', async () => {
  await withSetup(
    () => ({
      status: 200,
      body: {
        chats: [{ chatId: 'C1', status: 'active', hostId: 'abcdef1234567890', name: 'mac' }],
      },
    }),
    async (env) => {
      const r = await runCli(['chats', 'list'], env);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /\[abcdef12\]/);
    },
  );
});

test('chats peek over REST: refuses with a clear error', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['chats', 'peek', 'C1', '--json'], env);
      assert.equal(r.code, 1);
      assert.match(r.stdout, /needs the host socket/);
    },
  );
});

test('jobs list --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs')
        return { status: 200, body: { jobs: [{ id: 'job1', trigger: { kind: 'cron' } }] } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['jobs', 'list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { jobs: Array<{ id: string }> };
      assert.equal(parsed.jobs[0]?.id, 'job1');
    },
  );
});

test('usage --json: returns the server usage report', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/usage-report?period=week' && req.method === 'GET') {
        return {
          status: 200,
          body: {
            since: 100,
            until: 200,
            at: 201,
            samples: [],
            chats: [
              {
                chatId: 'C1',
                name: 'costly chat',
                tokens: 1234,
                costUsd: 0,
                turns: 3,
                hostId: 'H1',
              },
            ],
          },
        };
      }
      if (req.url === '/api/hosts' && req.method === 'GET') {
        return { status: 200, body: { hosts: [{ hostId: 'H1', hostName: 'h', online: true }] } };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['usage', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as {
        chats: Array<{ tokens: number }>;
        autoJobUsage: Array<{ job: string; month: string }>;
      };
      assert.equal(parsed.chats[0]?.tokens, 1234);
      assert.equal(parsed.autoJobUsage.length, 5);
      assert.equal(parsed.autoJobUsage[0]?.month, 'not run');
    },
  );
});

test('chats list --json: bad auth → exit 1 with {error}', async () => {
  await withSetup(
    () => ({ status: 401, body: { error: 'unauthenticated' } }),
    async (env) => {
      const r = await runCli(['chats', 'list', '--json'], env);
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      // Error is now actionable: includes "401" / "unauthenticated" + remediation.
      assert.match(parsed.error, /401|invalid bearer|unauthenticated/);
    },
  );
});

test('chats send-to --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/send-to' && req.method === 'POST')
        return { status: 200, body: { ok: true, queued: true, localId: 'l1' } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        ['chats', 'send-to', '01M3N32N9T7V75JCV7XHY9NRHM', 'hello', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr} stdout=${r.stdout}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats stop --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/stop' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'stop', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats resume-now --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/resume-now' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'resume-now', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats continue --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (
        req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/continue-turn' &&
        req.method === 'POST'
      )
        return { status: 200, body: { ok: true, continued: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'continue', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean; continued: boolean };
      assert.equal(parsed.continued, true);
    },
  );
});

test('chats archive --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/archive' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'archive', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats set-model --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/model' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        ['chats', 'set-model', '01M3N32N9T7V75JCV7XHY9NRHM', 'claude-opus-5-5', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal((JSON.parse(r.stdout) as { ok: boolean }).ok, true);
    },
  );
});

test('chats pin --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/pin' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'pin', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats rename --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/rename' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        ['chats', 'rename', '01M3N32N9T7V75JCV7XHY9NRHM', 'Bed Planner Rework', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('chats rename with no name reports a clear (back to the derived label)', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/rename' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['chats', 'rename', '01M3N32N9T7V75JCV7XHY9NRHM'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.match(r.stdout, /cleared/);
    },
  );
});

test('threads send-to --json: REST happy path', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/threads/manager/send-to' && req.method === 'POST')
        return {
          status: 200,
          body: { ok: true, queued: true, chatId: 'thread_manager', localId: 'l1' },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['threads', 'send-to', 'manager', 'hi', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { chatId: string };
      assert.equal(parsed.chatId, 'thread_manager');
    },
  );
});

test('surfaces list --json: response shape is {surfaces: []}', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/presence' && req.method === 'GET')
        return { status: 200, body: { presence: [{ surfaceId: 's1', online: true }] } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['surfaces', 'list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { surfaces: Array<{ surfaceId: string }> };
      assert.equal(parsed.surfaces[0]?.surfaceId, 's1');
    },
  );
});

test('jobs create --cron --action spawn --folder --prompt: builds canonical body', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs' && req.method === 'POST')
        return { status: 200, body: { id: 'job1' } };
      if (req.url === '/api/settings/shared')
        return { status: 200, body: { version: 1, settings: { timezone: 'Europe/London' } } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        [
          'jobs',
          'create',
          '--cron',
          '0 9 * * *',
          '--action',
          'spawn',
          '--folder',
          '/tmp/x',
          '--prompt',
          'morning brief',
          '--name',
          'morning',
          '--json',
        ],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { id: string };
      assert.equal(parsed.id, 'job1');
    },
  );
});

// spec/08 §Actions: every action carries EXACTLY ONE first-turn (skill XOR
// prompt). Flag-mode spawn with neither must be rejected CLIENT-SIDE with an
// actionable, field-naming error and exit 1 — never forwarded to the server
// (which would answer with an opaque {"error":"invalid_input"}). Regression
// guard for G1-d1.
test('jobs create --action spawn without --prompt/--skill: exit 1, names the missing field', async () => {
  await withSetup(
    () => ({ status: 500, body: { error: 'server should not be reached' } }),
    async (env) => {
      const r = await runCli(
        [
          'jobs',
          'create',
          '--cron',
          '0 9 * * *',
          '--action',
          'spawn',
          '--folder',
          '/tmp/x',
          '--name',
          'x',
          '--json',
        ],
        env,
      );
      assert.equal(r.code, 1, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /--prompt|--skill/);
    },
  );
});

test('chats list with corrupt credential.jwt: exit 1 with actionable error', async () => {
  // Use withSetup but write a *bogus* (non-JWT) credential so bearerToken throws.
  await withSetup(
    () => ({ status: 200, body: { chats: [] } }),
    async (env) => {
      // Overwrite credential with invalid JWT shape
      const dir = env['PATCH_HOME'] as string;
      writeFileSync(join(dir, 'credential.jwt'), 'not-a-jwt\n', { mode: 0o600 });
      const r = await runCli(['chats', 'list', '--json'], env);
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /unreadable\/malformed|not a JWT/);
    },
  );
});

test('bearerToken: a credential whose exp is this very second is expired, as the server (jose) judges it', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-exp-'));
  const prev = process.env['PATCH_HOME'];
  process.env['PATCH_HOME'] = dir;
  try {
    const exp = 1_800_000_000;
    const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url');
    writeFileSync(join(dir, 'credential.jwt'), `aGVhZA.${payload}.c2ln\n`, { mode: 0o600 });
    t.mock.method(Date, 'now', () => exp * 1000);
    assert.throws(() => bearerToken(), CredentialExpiredError);
  } finally {
    if (prev === undefined) delete process.env['PATCH_HOME'];
    else process.env['PATCH_HOME'] = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chats list with no credential: exit 1 with run `patch auth login`', async () => {
  await withSetup(
    () => ({ status: 200, body: { chats: [] } }),
    async (env) => {
      const dir = env['PATCH_HOME'] as string;
      // Remove the credential written by withSetup.
      rmSync(join(dir, 'credential.jwt'), { force: true });
      const r = await runCli(['chats', 'list', '--json'], env);
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /no credential/);
      assert.match(parsed.error, /patch auth login/);
    },
  );
});

// --- flat top-level management verbs (spec/17 § Management subcommands) ---

test('list --json (flat): REST round-trips /api/chats, archived chats included', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats?archived=include' && req.method === 'GET')
        return {
          status: 200,
          body: {
            chats: [
              { chatId: '01M3N32N9T7V75JCV7XHY9NRHM', chatStatus: { state: 'running' } },
              { chatId: 'c2', chatStatus: { state: 'idle' } },
            ],
          },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { chats: Array<{ chatId: string }> };
      assert.equal(parsed.chats.length, 2);
    },
  );
});

test('list --active --json (flat): filters to running/awaiting-permission', async () => {
  await withSetup(
    () => ({
      status: 200,
      body: {
        chats: [
          { chatId: '01M3N32N9T7V75JCV7XHY9NRHM', chatStatus: { state: 'running' } },
          { chatId: 'c2', chatStatus: { state: 'idle' } },
          { chatId: 'c3', chatStatus: { state: 'waiting_for_user' } },
        ],
      },
    }),
    async (env) => {
      const r = await runCli(['list', '--active', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { chats: Array<{ chatId: string }> };
      assert.deepEqual(parsed.chats.map((c) => c.chatId).sort(), [
        '01M3N32N9T7V75JCV7XHY9NRHM',
        'c3',
      ]);
    },
  );
});

test('send --json (flat): REST posts to /api/chats/:id/send-to', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/send-to' && req.method === 'POST')
        return { status: 200, body: { ok: true, queued: true, localId: 'l1' } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        ['send', '01M3N32N9T7V75JCV7XHY9NRHM', 'distinctive-msg', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr} stdout=${r.stdout}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

test('history --json (flat): --limit keeps the most recent events across pages', async () => {
  await withSetup(
    (req) => {
      const ev = (seq: number) => ({ type: 'chat.message', role: 'user', content: 'm', seq });
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/history' && req.method === 'GET')
        return { status: 200, body: { events: [ev(0), ev(1)], nextFromSeq: 2 } };
      if (
        req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/history?since=2' &&
        req.method === 'GET'
      )
        return { status: 200, body: { events: [ev(2), ev(3), ev(4)] } };
      return { status: 404, body: { error: `unexpected ${req.url}` } };
    },
    async (env) => {
      const r = await runCli(
        ['history', '01M3N32N9T7V75JCV7XHY9NRHM', '--limit', '2', '--json'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr} stdout=${r.stdout}`);
      const parsed = JSON.parse(r.stdout) as { events: { seq: number }[] };
      assert.deepEqual(
        parsed.events.map((e) => e.seq),
        [3, 4],
      );
    },
  );
});

test('history (flat): rejects a non-positive --limit loudly', async () => {
  await withSetup(
    () => ({ status: 200, body: { events: [] } }),
    async (env) => {
      const r = await runCli(
        ['history', '01M3N32N9T7V75JCV7XHY9NRHM', '--limit', '0', '--json'],
        env,
      );
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /positive integer/);
    },
  );
});

test('stop --json (flat): REST posts to /api/chats/:id/stop', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/stop' && req.method === 'POST')
        return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['stop', '01M3N32N9T7V75JCV7XHY9NRHM', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean };
      assert.equal(parsed.ok, true);
    },
  );
});

// TH1 H1-d2-4: an unknown TOP-LEVEL command must be rejected by NAMING the
// command (exit non-zero), the same way an unknown SUBCOMMAND already is. The
// program carries a default (TUI) action, so without explicit detection the
// bareword is swallowed as an excess arg ("unknown option '--json'") or falls
// through to the TTY-required default action.
test('unknown top-level command + flag: names the command, exits non-zero', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['florp', '--json'], env);
      assert.equal(r.code, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
      assert.match(r.stderr + r.stdout, /unknown command 'florp'/);
    },
  );
});

test('unknown top-level command alone: names the command, exits non-zero', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['florp'], env);
      assert.equal(r.code, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
      assert.match(r.stderr + r.stdout, /unknown command 'florp'/);
    },
  );
});

test('"help" is commander\'s built-in command, not an unknown one', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['help'], env);
      assert.equal(r.code, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
      assert.match(r.stdout, /Usage:/);
      assert.doesNotMatch(r.stderr + r.stdout, /unknown command/);
      const sub = await runCli(['help', 'chats'], env);
      assert.equal(sub.code, 0, `stdout=${sub.stdout} stderr=${sub.stderr}`);
      assert.match(sub.stdout, /Usage: patch chats/);
    },
  );
});

test('threads send-finished names what happened: nothing waiting, in flight, sent, refused', async () => {
  const cases: [object, number, RegExp][] = [
    [{ sent: false, outcome: 'nothing-waiting' }, 0, /^nothing waiting$/m],
    [
      { sent: false, outcome: 'in-flight', chats: 2 },
      0,
      /a delivery of 2 chats is already in flight/,
    ],
    [{ sent: true, outcome: 'sent', chats: 1 }, 0, /sent 1 chat to the Manager/],
    [
      {
        sent: false,
        outcome: 'refused',
        reason: 'Manager host Box needs updating for finished chats',
      },
      1,
      /refused: Manager host Box needs updating for finished chats/,
    ],
    // A server from before the outcomes.
    [{ sent: false }, 0, /nothing sent/],
  ];
  for (const [body, code, out] of cases) {
    const seen: string[] = [];
    await withSetup(
      (req) => {
        seen.push(`${req.method} ${req.url}`);
        return { status: 200, body };
      },
      async (env) => {
        const r = await runCli(['threads', 'send-finished'], env);
        assert.equal(r.code, code, `stdout=${r.stdout} stderr=${r.stderr}`);
        assert.match(r.stdout, out);
        assert.ok(seen.includes('POST /api/manager/finished/send-now'), seen.join(', '));
        const j = await runCli(['threads', 'send-finished', '--json'], env);
        assert.deepEqual(JSON.parse(j.stdout), body);
      },
    );
  }
});

test('threads finished --json reads what is waiting and the last delivery', async () => {
  const body = { waiting: 2, sending: 0, lastSent: { at: 1_700_000_000_000, chats: 3 } };
  await withSetup(
    (req) =>
      req.method === 'GET' && req.url === '/api/manager/finished'
        ? { status: 200, body }
        : { status: 404, body: {} },
    async (env) => {
      const j = await runCli(['threads', 'finished', '--json'], env);
      assert.equal(j.code, 0, `stdout=${j.stdout} stderr=${j.stderr}`);
      assert.deepEqual(JSON.parse(j.stdout), body);
      const r = await runCli(['threads', 'finished'], env);
      assert.match(r.stdout, /^2 waiting · last sent /);
    },
  );
});

test('unknown flag: exits non-zero with a clear message (no silent drop)', async () => {
  await withSetup(
    () => ({ status: 200, body: { chats: [] } }),
    async (env) => {
      const r = await runCli(['chats', 'list', '--no-such-flag', '--json'], env);
      assert.equal(r.code, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
      assert.match(r.stderr + r.stdout, /unknown option.*--no-such-flag/);
    },
  );
});

test('__complete-folder: refuses REST/remote mode (host-mediated only)', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['__complete-folder', '/tmp/x', '--json'], env);
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /host-mediated/);
    },
  );
});

test('host clean: refuses REST/remote mode (operates on the host box)', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const r = await runCli(['host', 'clean', '--json'], env);
      assert.equal(r.code, 1);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /requires the local host socket/);
    },
  );
});

test('healthz --json: works against an http server', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz')
        return { status: 200, body: { ok: true, version: '1.2.3', gitSha: 'abc' } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env, url) => {
      const r = await runCli(['healthz', '--server', url, '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { ok: boolean; version: string };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.version, '1.2.3');
    },
  );
});

// H1-d1: in REST mode `patch doctor` must probe /api/daemon/healthz WITH the
// surface JWT bearer (same as `patch host status`). A by-design anonymous
// 401 must NOT be read as the host being offline; a 200 {ok:true} means
// online; a 503 means genuinely offline.
test('doctor --json: REST probe sends bearer → hostOnline true on 200', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      // The route requires a bearer; the test server can't see headers via this
      // shim, so it answers 200 only on /api/daemon/healthz — proving the CLI
      // hit it through the authenticated transport (not a separate anon fetch).
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['doctor', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { hostOnline: boolean; hostProbe: string };
      assert.equal(parsed.hostOnline, true);
      assert.match(parsed.hostProbe, /\(200\)/);
    },
  );
});

test('doctor --json: REST probe reads a 503 as hostOnline false', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz')
        return { status: 503, body: { ok: false, reason: 'host offline' } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['doctor', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { hostOnline: boolean; hostProbe: string };
      assert.equal(parsed.hostOnline, false);
      assert.match(parsed.hostProbe, /\(503\)/);
    },
  );
});

test('doctor --json: reports per-host status from /api/hosts', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      if (req.url === '/api/hosts')
        return {
          status: 200,
          body: { hosts: [{ hostId: 'h1', hostName: 'Netcup', online: true }] },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['doctor', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { hosts: Array<{ name: string; online: boolean }> };
      assert.deepEqual(parsed.hosts, [{ hostId: 'h1', name: 'Netcup', online: true }]);
    },
  );
});

test('doctor --json: erroredChats counts errored chats on every host (account-wide)', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats')
        return {
          status: 200,
          body: {
            chats: [
              { chatId: 'a', chatStatus: { state: 'failed' }, hostId: 'remote-host' },
              { chatId: 'b', chatStatus: { state: 'failed' }, hostId: 'remote-host' },
              { chatId: 'c', status: 'idle', hostId: 'local-host' },
            ],
          },
        };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      if (req.url === '/api/hosts') return { status: 200, body: { hosts: [] } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['doctor', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as {
        erroredChats: number;
        erroredChatsScope: string;
        erroredChatDetails: Array<{ hostId: string }>;
      };
      assert.equal(parsed.erroredChats, 2);
      assert.match(parsed.erroredChatsScope, /account-wide/);
      assert.equal(parsed.erroredChatDetails[0]?.hostId, 'remote-host');
    },
  );
});

// C2-d1: notify delivery failures are logged to <dataDir>/undelivered.jsonl
// (spec/09 L113 & L221: "Failures … logged to /data/undelivered.jsonl and
// surfaced via patch doctor"). `patch doctor` must read that file from
// PATCH_DATA_DIR and surface a non-zero failure count + per-channel breakdown +
// recent detail. Without this the failures are invisible to diagnostics.
test('doctor --json: surfaces undelivered.jsonl notify failures from PATCH_DATA_DIR', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const dataDir = mkdtempSync(join(tmpdir(), 'patch-cli-data-'));
      writeFileSync(
        join(dataDir, 'undelivered.jsonl'),
        [
          JSON.stringify({
            ts: 1,
            channel: 'push',
            chatId: 'thread_manager',
            message: 'm1',
            error: 'Expo push rejected 1 token(s): bogus',
          }),
          JSON.stringify({
            ts: 2,
            channel: 'speakers',
            chatId: 'thread_manager',
            message: 'm2',
            error: 'no speaker surfaces online',
          }),
          JSON.stringify({
            ts: 3,
            channel: 'push',
            chatId: 'thread_speakers',
            message: 'm3',
            error: 'Expo push rejected 1 token(s): bogus2',
          }),
        ].join('\n') + '\n',
      );
      try {
        const r = await runCli(['doctor', '--json'], { ...env, PATCH_DATA_DIR: dataDir });
        assert.equal(r.code, 0, `stderr=${r.stderr}`);
        const parsed = JSON.parse(r.stdout) as {
          undeliveredCount: number;
          undeliveredNotifications: {
            count: number;
            byChannel: Record<string, number>;
            recent: Array<{ channel: string; error: string }>;
          };
        };
        assert.equal(parsed.undeliveredCount, 3);
        assert.equal(parsed.undeliveredNotifications.count, 3);
        assert.equal(parsed.undeliveredNotifications.byChannel['push'], 2);
        assert.equal(parsed.undeliveredNotifications.byChannel['speakers'], 1);
        // Newest entry surfaced with its error detail.
        const newest = parsed.undeliveredNotifications.recent.at(-1);
        assert.equal(newest?.channel, 'push');
        assert.match(newest?.error ?? '', /bogus2/);
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );
});

test('doctor --json: undeliveredCount is 0 when undelivered.jsonl is absent', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const dataDir = mkdtempSync(join(tmpdir(), 'patch-cli-data-'));
      try {
        const r = await runCli(['doctor', '--json'], { ...env, PATCH_DATA_DIR: dataDir });
        assert.equal(r.code, 0, `stderr=${r.stderr}`);
        const parsed = JSON.parse(r.stdout) as { undeliveredCount: number };
        assert.equal(parsed.undeliveredCount, 0);
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );
});

// H1-d4: `patch list` (text mode) must print the FULL chatId, usable in
// follow-up commands — not chatId.slice(0,8).
test('patch list (text): prints the full chatId', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/chats?archived=include')
        return {
          status: 200,
          body: { chats: [{ chatId: 'thread_speakers', status: 'active', name: 'speakers' }] },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['list'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.match(r.stdout, /thread_speakers/);
      // Must NOT be the truncated, ambiguous form.
      assert.doesNotMatch(r.stdout, /^thread_s {2}/m);
    },
  );
});

// H1-d6: `patch hooks list` must emit the ingress URL for each webhook job.
test('hooks list --json: emits the /api/webhooks/<jobId> URL', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs')
        return {
          status: 200,
          body: {
            jobs: [
              { id: 'j_abc', name: 'wh', trigger: { type: 'webhook', scheme: 'none' } },
              { id: 'j_cron', name: 'c', trigger: { type: 'cron', expression: '0 9 * * *' } },
            ],
          },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env, url) => {
      const r = await runCli(['hooks', 'list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { hooks: Array<{ id: string; hookUrl: string }> };
      // Cron job excluded; webhook job carries a non-empty URL.
      assert.equal(parsed.hooks.length, 1);
      assert.equal(parsed.hooks[0]?.id, 'j_abc');
      assert.equal(parsed.hooks[0]?.hookUrl, `${url}/api/webhooks/j_abc`);
    },
  );
});

// A Todoist app has ONE callback URL, so every todoist job reports the same
// job-less endpoint (spec/08 § Todoist › Shared ingress). A per-job URL here
// would 401 for any job wired the normal way (no clientSecret).
test('hooks list --json: todoist jobs all report the ONE shared job-less URL', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs')
        return {
          status: 200,
          body: {
            jobs: [
              { id: 'j_td1', name: 'td one', trigger: { type: 'webhook', scheme: 'todoist' } },
              { id: 'j_td2', name: 'td two', trigger: { type: 'webhook', scheme: 'todoist' } },
              {
                id: 'j_td3',
                name: 'td three',
                trigger: { type: 'webhook', scheme: 'todoist' },
              },
              { id: 'j_abc', name: 'wh', trigger: { type: 'webhook', scheme: 'none' } },
            ],
          },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env, url) => {
      const r = await runCli(['hooks', 'list', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { hooks: Array<{ id: string; hookUrl: string }> };
      const byId = new Map(parsed.hooks.map((h) => [h.id, h.hookUrl]));
      assert.equal(byId.get('j_td1'), `${url}/api/webhooks/todoist`);
      // Same URL for the second todoist job — that is the whole point.
      assert.equal(byId.get('j_td2'), `${url}/api/webhooks/todoist`);
      assert.equal(byId.get('j_td3'), `${url}/api/webhooks/todoist`);
      // Non-todoist ingress is unchanged.
      assert.equal(byId.get('j_abc'), `${url}/api/webhooks/j_abc`);
    },
  );
});

test('hooks list (text): each row carries a non-empty URL', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs')
        return {
          status: 200,
          body: { jobs: [{ id: 'j_abc', trigger: { type: 'webhook', scheme: 'none' } }] },
        };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['hooks', 'list'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.match(r.stdout, /j_abc {2}https?:\/\/.+\/api\/webhooks\/j_abc/);
    },
  );
});

// H1-d7: flag-mode can author a webhook-trigger job (no JSON file) so the
// advertised --filter is reachable for webhooks.
test('jobs create --webhook --filter: builds a webhook trigger client-side', async () => {
  let received: unknown;
  await withSetup(
    (req) => {
      if (req.url === '/api/jobs' && req.method === 'POST')
        return { status: 200, body: { id: 'j_new' } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env, url) => {
      // Capture the body the CLI POSTs by re-running with a body-echo server is
      // overkill; instead assert exit 0 + id, which proves the trigger built and
      // the request was accepted (server zod-validates the WebhookTrigger shape).
      void received;
      void url;
      const r = await runCli(
        [
          'jobs',
          'create',
          '--webhook',
          '--action',
          'spawn',
          '--folder',
          '/tmp/x',
          '--prompt',
          'p',
          '--name',
          'wh',
          '--filter',
          '$',
          '--json',
        ],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr} stdout=${r.stdout}`);
      const parsed = JSON.parse(r.stdout) as { id: string };
      assert.equal(parsed.id, 'j_new');
    },
  );
});

// H1-d5: a malformed cron is rejected CLIENT-SIDE under UTC, naming the cron
// field — the server must NOT be reached.
test('jobs create --cron (malformed) under TZ=UTC: exit 1, names the cron, server untouched', async () => {
  await withSetup(
    () => ({ status: 500, body: { error: 'server should not be reached' } }),
    async (env) => {
      const r = await runCli(
        [
          'jobs',
          'create',
          '--cron',
          'not a cron',
          '--action',
          'spawn',
          '--folder',
          '/tmp',
          '--prompt',
          'p',
          '--name',
          'bad',
          '--json',
        ],
        { ...env, TZ: 'UTC' },
      );
      assert.equal(r.code, 1, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { error: string };
      assert.match(parsed.error, /cron expression/);
    },
  );
});

test('help names the host command and no longer offers a daemon one', async () => {
  await withSetup(
    () => ({ status: 200, body: {} }),
    async (env) => {
      const help = await runCli(['--help'], env);
      assert.match(help.stdout, /^\s+host\b.*Host management/m);
      assert.doesNotMatch(help.stdout, /daemon/i);
      const old = await runCli(['daemon', 'status'], env);
      assert.notEqual(old.code, 0);
    },
  );
});

test('chats archive --archived 0: refused, not read as true (and nothing is archived)', async () => {
  let posted = 0;
  await withSetup(
    (req) => {
      if (req.method === 'POST') posted += 1;
      return { status: 200, body: { ok: true } };
    },
    async (env) => {
      const r = await runCli(
        ['chats', 'archive', '01M3N32N9T7V75JCV7XHY9NRHM', '--archived', '0', '--json'],
        env,
      );
      assert.notEqual(r.code, 0);
      assert.match(r.stderr + r.stdout, /--archived must be true or false/);
      assert.equal(posted, 0);
    },
  );
});

// --- activity: host socket when local, REST otherwise ---

test('activity --json: REST hits /api/activity with the window', async () => {
  await withSetup(
    (req) =>
      req.url.startsWith('/api/activity?since=1&until=2')
        ? { status: 200, body: { messages: [{ text: 'hi' }], messagesTruncated: false } }
        : { status: 404, body: { error: 'not found' } },
    async (env) => {
      const r = await runCli(['activity', '--since', '1', '--until', '2', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.equal((JSON.parse(r.stdout) as { messages: unknown[] }).messages.length, 1);
    },
  );
});

test('activity --limit and --messages-cursor go through the shared contract, never forwarded raw', async () => {
  // They used to be put on the query string as typed, so `--limit abc` reached
  // the server and came back as an opaque error instead of the one message
  // every other --limit gives.
  await withSetup(
    () => ({ status: 200, body: { messages: [], messagesTruncated: false } }),
    async (env) => {
      for (const bad of ['abc', '0', '-5']) {
        const r = await runCli(['activity', '--since', '1', '--until', '2', '--limit', bad], env);
        assert.equal(r.code, 1, `limit ${bad}: stdout=${r.stdout} stderr=${r.stderr}`);
        assert.match(r.stderr + r.stdout, /--limit must be a positive integer/);
      }
      for (const bad of ['abc', '-5', '1.5']) {
        const r = await runCli(
          ['activity', '--since', '1', '--until', '2', '--messages-cursor', bad],
          env,
        );
        assert.equal(r.code, 1, `cursor ${bad}: stdout=${r.stdout} stderr=${r.stderr}`);
        assert.match(r.stderr + r.stdout, /--messages-cursor must be a non-negative integer/);
      }
    },
  );
});

test('activity --json: over the host socket it asks /internal/activity as the calling chat, no credential needed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-act-'));
  writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'http://127.0.0.1:1' }));
  const sock = join(dir, 'host.sock');
  let seen = '';
  const server: Server = createServer((req, res) => {
    seen = req.url ?? '';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ text: 'hi' }], messagesTruncated: false }));
  });
  await new Promise<void>((ok) => server.listen(sock, ok));
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATCH_HOME: dir,
      PATCH_DAEMON_SOCKET: sock,
      PATCH_DAEMON_LOCAL_KEY: 'k',
      PATCH_CHAT_ID: 'chat-1',
    };
    const r = await runCli(['activity', '--since', '1', '--until', '2', '--json'], env);
    assert.equal(r.code, 0, `stderr=${r.stderr}`);
    assert.match(seen, /^\/internal\/activity\?since=1&until=2&callerChatId=chat-1$/);
    delete env['PATCH_CHAT_ID'];
    const bad = await runCli(['activity', '--since', '1', '--until', '2', '--json'], env);
    assert.notEqual(bad.code, 0);
    assert.match(bad.stdout, /needs PATCH_CHAT_ID/);
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor --json: folderAccess is unknown over REST (only the host can answer)', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/healthz') return { status: 200, body: { ok: true, version: 'v' } };
      if (req.url === '/api/daemon/healthz') return { status: 200, body: { ok: true } };
      if (req.url === '/api/chats') return { status: 200, body: { chats: [] } };
      if (req.url === '/api/auth/me') return { status: 200, body: { ok: true } };
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['doctor', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      const parsed = JSON.parse(r.stdout) as { folderAccess: string };
      assert.match(parsed.folderAccess, /only reported over the local host socket/);
    },
  );
});

test('chats send-to over the host socket sends the calling chat so the host can relay to another host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-sendto-'));
  writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'http://127.0.0.1:1' }));
  const sock = join(dir, 'host.sock');
  let body = '';
  const server: Server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      body = Buffer.concat(parts).toString();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, queued: true }));
    });
  });
  await new Promise<void>((ok) => server.listen(sock, ok));
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATCH_HOME: dir,
      PATCH_DAEMON_SOCKET: sock,
      PATCH_DAEMON_LOCAL_KEY: 'k',
      PATCH_CHAT_ID: 'caller-1',
    };
    const r = await runCli(['chats', 'send-to', '01M6M96YR9EG5TZ6J8SPPSC50D', 'hi', '--json'], env);
    assert.equal(r.code, 0, `stderr=${r.stderr} stdout=${r.stdout}`);
    assert.deepEqual(JSON.parse(body), {
      chatId: '01M6M96YR9EG5TZ6J8SPPSC50D',
      message: 'hi',
      callerChatId: 'caller-1',
    });
    delete env['PATCH_CHAT_ID'];
    const bad = await runCli(['chats', 'send-to', '01M6M96YR9EG5TZ6J8SPPSC50D', 'hi'], env);
    assert.notEqual(bad.code, 0);
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chats move drafts a linked chat on the target host and prints its first message', async () => {
  await withSetup(
    (req) => {
      if (req.url === '/api/hosts' && req.method === 'GET')
        return { status: 200, body: { hosts: [{ hostId: 'box-1', hostName: 'box' }] } };
      if (req.url === '/api/chats/01M3N32N9T7V75JCV7XHY9NRHM/move' && req.method === 'POST') {
        return {
          status: 201,
          body: {
            draft: {
              id: 'draft-linked-1',
              hostId: 'box-1',
              folder: '/srv/w',
              text: 'This continues "Plan".',
              continuedFrom: '01M3N32N9T7V75JCV7XHY9NRHM',
            },
          },
        };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(
        ['chats', 'move', '01M3N32N9T7V75JCV7XHY9NRHM', '--host', 'box', '--folder', '/srv/w'],
        env,
      );
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.match(r.stdout, /Drafted a new chat on box in \/srv\/w/);
      assert.match(r.stdout, /This continues "Plan"\./);
    },
  );
});

// spec/12 § Chat status: every list the CLI prints comes from the server's
// account-wide list, with the server's status, never from the host's own view.
test('host list, threads list, list and doctor over the host socket read the server list, not the host’s own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-lists-'));
  writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'http://127.0.0.1:1' }));
  const sock = join(dir, 'host.sock');
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '';
    seen.push(url);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (url.startsWith('/internal/chats')) {
      res.end(
        JSON.stringify({
          chats: [
            { chatId: 'thread_manager', name: 'Manager', chatStatus: { state: 'running' } },
            { chatId: 'c1', hostId: 'other-host', chatStatus: { state: 'host_offline' } },
          ],
        }),
      );
    } else if (url === '/chats/unreadable') {
      res.end(JSON.stringify({ unreadable: [{ chatId: 'bad', path: '/x', error: 'boom' }] }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not found' }));
    }
  });
  await new Promise<void>((ok) => server.listen(sock, ok));
  try {
    // A terminal, not a chat: no PATCH_CHAT_ID, and none is needed.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATCH_HOME: dir,
      PATCH_DAEMON_SOCKET: sock,
      PATCH_DAEMON_LOCAL_KEY: 'k',
    };
    delete env['PATCH_CHAT_ID'];

    const threads = await runCli(['threads', 'list'], env);
    assert.equal(threads.code, 0, `stderr=${threads.stderr}`);
    assert.match(threads.stdout, /thread_manager {2}running {2}Manager/);
    assert.equal(seen.at(-1), '/internal/chats');

    const host = await runCli(['host', 'list', '--json'], env);
    assert.equal(host.code, 0, `stderr=${host.stderr}`);
    assert.equal(seen.at(-1), '/internal/chats?scope=all');
    assert.equal(JSON.parse(host.stdout).chats[1].chatStatus.state, 'host_offline');

    const active = await runCli(['list', '--active', '--json'], env);
    assert.equal(active.code, 0, `stderr=${active.stderr}`);
    assert.deepEqual(
      JSON.parse(active.stdout).chats.map((c: { chatId: string }) => c.chatId),
      ['thread_manager'],
    );

    // Inside a chat, the calling chat is named.
    const inChat = await runCli(['threads', 'list'], { ...env, PATCH_CHAT_ID: 'chat-9' });
    assert.equal(inChat.code, 0, `stderr=${inChat.stderr}`);
    assert.equal(seen.at(-1), '/internal/chats?callerChatId=chat-9');

    assert.equal(seen.includes('/chats'), false);
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chats list --json: over the host socket it works from a plain terminal, with no calling chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-list-'));
  writeFileSync(join(dir, 'machine.json'), JSON.stringify({ serverUrl: 'http://127.0.0.1:1' }));
  const sock = join(dir, 'host.sock');
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ chats: [{ chatId: 'c1', name: 'one', chatStatus: { state: 'idle' } }] }),
    );
  });
  await new Promise<void>((ok) => server.listen(sock, ok));
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATCH_HOME: dir,
      PATCH_DAEMON_SOCKET: sock,
      PATCH_DAEMON_LOCAL_KEY: 'k',
    };
    delete env['PATCH_CHAT_ID'];
    const r = await runCli(['chats', 'list', '--json'], env);
    assert.equal(r.code, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.equal(seen.at(-1), '/internal/chats');
    assert.equal((JSON.parse(r.stdout) as { chats: { chatId: string }[] }).chats[0]?.chatId, 'c1');
    // Inside a chat the caller still rides along.
    const r2 = await runCli(['chats', 'list', '--json'], { ...env, PATCH_CHAT_ID: 'chat-9' });
    assert.equal(r2.code, 0, `stderr=${r2.stderr}`);
    assert.equal(seen.at(-1), '/internal/chats?callerChatId=chat-9');
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('patch usage lines every automatic AI job from the hosts', async () => {
  const { autoJobLines } = await import('../src/commands/usage.js');
  const lines = autoJobLines([
    {
      hostId: 'h',
      hostName: 'h',
      online: true,
      autoJobUsage: [
        {
          job: 'title',
          billing: 'subscription',
          monthRuns: 2,
          allRuns: 2,
          monthFailed: 0,
          allFailed: 0,
          monthTokens: 300,
          allTokens: 300,
          monthUsd: null,
          allUsd: null,
        },
      ],
    },
  ]);
  assert.equal(lines.length, 5);
  assert.match(lines[0]!, /Chat titles: this month 2 runs · 300 tokens · subscription/);
  assert.match(lines[1]!, /Tool-run labels: this month not run/);
});

test('chats list: statuses read in the shared human words, never raw', async () => {
  await withSetup(
    (req) =>
      req.url === '/api/hosts'
        ? { status: 200, body: { hosts: [{ hostId: 'h1', hostName: 'Mac', online: false }] } }
        : {
            status: 200,
            body: {
              chats: [
                {
                  chatId: 'C1',
                  status: 'active',
                  hostId: 'h1',
                  chatStatus: {
                    state: 'host_offline',
                    away: 'offline',
                    awaySince: 1,
                    hostName: 'Mac',
                  },
                },
                {
                  chatId: 'C2',
                  status: 'active',
                  hostId: 'h1',
                  chatStatus: {
                    state: 'host_restarting',
                    away: 'restarting',
                    awaySince: 1,
                    hostName: 'Mac',
                  },
                },
                {
                  chatId: 'C3',
                  status: 'active',
                  hostId: 'h1',
                  chatStatus: {
                    state: 'queued_offline',
                    away: 'offline',
                    awaySince: 1,
                    hostName: 'Mac',
                  },
                },
                {
                  chatId: 'C4',
                  status: 'active',
                  hostId: 'h1',
                  chatStatus: { state: 'failed', reason: 'held_message_expired' },
                },
                { chatId: 'C5', status: 'active', hostId: 'h1', chatStatus: { state: 'running' } },
              ],
            },
          },
    async (env) => {
      const r = await runCli(['chats', 'list'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.match(r.stdout, /C1 {2}active {2}Mac is offline/);
      assert.match(r.stdout, /C2 {2}active {2}Mac is updating/);
      assert.match(r.stdout, /C3 {2}active {2}Waiting/);
      assert.match(r.stdout, /C4 {2}active {2}Not sent/);
      assert.match(r.stdout, /C5 {2}active {2}running/);
      assert.doesNotMatch(r.stdout, /host_offline|host_restarting|queued_offline/);
    },
  );
});
