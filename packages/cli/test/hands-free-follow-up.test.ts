// `patch settings set hands-free-follow-up` (spec/07 § Session modes): the
// hands-free follow-up window, off by default, set in seconds. Same
// real-http-server harness as message-hooks.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliEntry = join(__dirname, '..', 'dist', 'index.js');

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
      const dir = mkdtempSync(join(tmpdir(), 'patch-cli-followup-'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'credential.jwt'), 'aGVhZA.e30.c2ln\n', { mode: 0o600 });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATCH_HOME: dir,
        PATCH_SERVER_URL: `http://127.0.0.1:${addr.port}`,
      };
      delete env['PATCH_DAEMON_SOCKET'];
      delete env['PATCH_DAEMON_LOCAL_KEY'];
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

function runCli(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliEntry, ...args], { env, stdio: 'pipe' });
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

test('settings set hands-free-follow-up 30 writes handsFreeFollowUpSeconds: 30', async () => {
  const patches: unknown[] = [];
  await withSetup(
    (req) => {
      if (req.url === '/api/settings/shared' && req.method === 'GET')
        return { status: 200, body: { version: 1, settings: { handsFreeFollowUpSeconds: 0 } } };
      if (req.url === '/api/settings' && req.method === 'PATCH') {
        patches.push(req.body);
        return { status: 200, body: { version: 2 } };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['settings', 'set', 'hands-free-follow-up', '30', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.deepEqual(patches, [{ handsFreeFollowUpSeconds: 30 }]);
    },
  );
});

test('settings set hands-free-follow-up 0 turns it off', async () => {
  const patches: unknown[] = [];
  await withSetup(
    (req) => {
      if (req.url === '/api/settings/shared' && req.method === 'GET')
        return { status: 200, body: { version: 1, settings: { handsFreeFollowUpSeconds: 30 } } };
      if (req.url === '/api/settings' && req.method === 'PATCH') {
        patches.push(req.body);
        return { status: 200, body: { version: 2 } };
      }
      return { status: 404, body: { error: 'not found' } };
    },
    async (env) => {
      const r = await runCli(['settings', 'set', 'hands-free-follow-up', '0', '--json'], env);
      assert.equal(r.code, 0, `stderr=${r.stderr}`);
      assert.deepEqual(patches, [{ handsFreeFollowUpSeconds: 0 }]);
    },
  );
});
