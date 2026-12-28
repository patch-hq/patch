// `patch jobs test-gate`, `patch jobs run`, and a 400's issues, against a stub server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCli, type CliResult } from './helpers/runCli.js';

interface Seen {
  method: string;
  url: string;
  body: unknown;
}
interface Reply {
  status: number;
  body: unknown;
}

async function withStub(
  answer: (req: Seen) => Reply,
  fn: (run: (args: string[]) => Promise<CliResult>, seen: Seen[], dir: string) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const s: Seen = {
        method: req.method ?? '',
        url: req.url ?? '',
        body: raw.length > 0 ? JSON.parse(raw) : undefined,
      };
      seen.push(s);
      const r = answer(s);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr !== 'object') throw new Error('no addr');
  const dir = mkdtempSync(join(tmpdir(), 'patch-cli-gate-'));
  writeFileSync(join(dir, 'credential.jwt'), 'aGVhZA.e30.c2ln\n', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATCH_HOME: dir,
    PATCH_SERVER_URL: `http://127.0.0.1:${addr.port}`,
  };
  delete env['PATCH_HOST_SOCKET'];
  try {
    await fn((args) => runCli(args, env), seen, dir);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
}

const GATE = { hostId: 'h1', folder: '/f', command: './check.sh' };

const gateAnswer =
  (result: Reply['body']) =>
  (req: Seen): Reply =>
    req.method === 'POST' && req.url === '/api/jobs/gate-test'
      ? { status: 200, body: result }
      : req.url === '/api/jobs/j1'
        ? { status: 200, body: { id: 'j1', gate: GATE } }
        : { status: 404, body: { error: 'not found' } };

test('test-gate: run exits 0, skip 10, broken 20, each with --json as one document', async () => {
  const cases = [
    { result: 'run', exitCode: 0, stdout: 'two new\n' },
    { result: 'skip', reason: 'nothing new', exitCode: 1, stdout: 'nothing new\n' },
    { result: 'broken', reason: 'timed out', exitCode: null, stdout: '' },
  ] as const;
  const codes = { run: 0, skip: 10, broken: 20 };
  for (const c of cases) {
    await withStub(gateAnswer(c), async (run, seen) => {
      const r = await run(['jobs', 'test-gate', 'j1', '--json']);
      assert.equal(r.code, codes[c.result], r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), c);
      const post = seen.find((s) => s.method === 'POST');
      assert.deepEqual(post?.body, { gate: GATE });
    });
  }
});

test('test-gate: human output says the result, the reason and what it printed', async () => {
  await withStub(
    gateAnswer({ result: 'skip', reason: 'nothing new', exitCode: 1, stdout: 'nothing new\n' }),
    async (run) => {
      const r = await run(['jobs', 'test-gate', 'j1']);
      assert.equal(r.code, 10);
      assert.equal(r.stdout, 'skip: nothing new\nnothing new\n');
    },
  );
});

test('test-gate: takes a job file or a bare gate file, without reading any job', async () => {
  await withStub(gateAnswer({ result: 'run', exitCode: 0, stdout: '' }), async (run, seen, dir) => {
    writeFileSync(join(dir, 'job.json'), JSON.stringify({ name: 'x', gate: GATE }));
    writeFileSync(join(dir, 'gate.json'), JSON.stringify(GATE));
    for (const f of ['job.json', 'gate.json']) {
      const r = await run(['jobs', 'test-gate', join(dir, f), '--json']);
      assert.equal(r.code, 0, r.stderr);
    }
    assert.deepEqual(
      seen.map((s) => `${s.method} ${s.url}`),
      ['POST /api/jobs/gate-test', 'POST /api/jobs/gate-test'],
    );
    assert.deepEqual(seen[1]?.body, { gate: GATE });
  });
});

test('test-gate: a job without a gate, and a missing file, exit 1 and say so', async () => {
  await withStub(
    (req) =>
      req.url === '/api/jobs/j2'
        ? { status: 200, body: { id: 'j2', gate: null } }
        : { status: 404, body: { error: 'x' } },
    async (run) => {
      const a = await run(['jobs', 'test-gate', 'j2']);
      assert.equal(a.code, 1);
      assert.match(a.stderr, /job j2 has no gate/);
      const b = await run(['jobs', 'test-gate', './nope.json']);
      assert.equal(b.code, 1);
      assert.match(b.stderr, /no such file/);
    },
  );
});

test('test-gate: an older server without the route gets a clear message, not a 404', async () => {
  await withStub(
    (req) =>
      req.url === '/api/jobs/j1'
        ? { status: 200, body: { id: 'j1', gate: GATE } }
        : {
            status: 404,
            body: { error: 'Not Found', message: 'Route POST:/api/jobs/gate-test not found' },
          },
    async (run) => {
      const r = await run(['jobs', 'test-gate', 'j1']);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /cannot test checks/);
      assert.match(r.stderr, /update the server/);
    },
  );
});

test('test-gate: help documents the exit codes and the one-document --json', async () => {
  await withStub(
    () => ({ status: 200, body: {} }),
    async (run) => {
      const r = await run(['jobs', 'test-gate', '--help']);
      assert.match(r.stdout, /0 {3}run/);
      assert.match(r.stdout, /10 {2}skip/);
      assert.match(r.stdout, /20 {2}broken/);
      assert.match(r.stdout, /one document/);
    },
  );
});

test('create and update help show a gate example, exit codes, {{gate.stdout}} and replace-whole', async () => {
  await withStub(
    () => ({ status: 200, body: {} }),
    async (run) => {
      for (const sub of ['create', 'update']) {
        const r = await run(['jobs', sub, '--help']);
        assert.match(r.stdout, /"gate": \{"hostId"/, sub);
        assert.match(r.stdout, /\{\{gate\.stdout\}\}/, sub);
        assert.match(r.stdout, /exit 1 with a reason printed/, sub);
        assert.match(r.stdout, /update replaces the whole gate/, sub);
      }
    },
  );
});

test('run: posts to the run endpoint and reports the fire', async () => {
  await withStub(
    (req) =>
      req.method === 'POST' && req.url === '/api/jobs/j1/run'
        ? { status: 200, body: { status: 'sent', fireId: 'f1' } }
        : { status: 404, body: { error: 'no' } },
    async (run) => {
      const r = await run(['jobs', 'run', 'j1']);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, 'sent  fire f1\n');
      const j = await run(['jobs', 'run', 'j1', '--json']);
      assert.deepEqual(JSON.parse(j.stdout), { status: 'sent', fireId: 'f1' });
    },
  );
});

test('an invalid body prints the server issues, each with its field', async () => {
  await withStub(
    () => ({
      status: 400,
      body: {
        error: 'invalid body',
        issues: [
          { path: ['gate', 'timeoutMs'], message: 'Number must be greater than or equal to 1000' },
          { path: ['action', 'prompt'], message: 'Required' },
        ],
      },
    }),
    async (run, _seen, dir) => {
      writeFileSync(join(dir, 'j.json'), '{}');
      const r = await run(['jobs', 'update', 'j1', join(dir, 'j.json')]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /invalid body/);
      assert.match(r.stderr, /gate\.timeoutMs: Number must be greater/);
      assert.match(r.stderr, /action\.prompt: Required/);
    },
  );
});
