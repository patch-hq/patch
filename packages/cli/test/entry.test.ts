// What only the program entry (src/index.ts) decides: unknown top-level
// commands, the built-in `help`, the top-level help text and `healthz`. Each
// case runs the compiled binary, because importing index.ts parses argv and
// exits.
//
// Must use async `spawn`, not `spawnSync`: this process hosts the HTTP server
// the child talks to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliEntry = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

function runBuilt(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env['PATCH_HOST_SOCKET'];
    const child = spawn(process.execPath, [cliEntry, ...args], { env, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('runBuilt: timed out after 15s'));
    }, 15_000);
    child.on('error', reject);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

// The program carries a default (TUI) action, so without explicit detection an
// unknown bareword is swallowed as an excess argument or falls through to the
// TTY-required default action.
test('an unknown top-level command is named and exits non-zero', async () => {
  for (const args of [['florp'], ['florp', '--json']]) {
    const r = await runBuilt(args);
    assert.equal(r.code, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stderr + r.stdout, /unknown command 'florp'/);
  }
});

test('"help" is commander\'s built-in command, not an unknown one', async () => {
  const r = await runBuilt(['help']);
  assert.equal(r.code, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stdout, /Usage:/);
  assert.doesNotMatch(r.stderr + r.stdout, /unknown command/);
  const sub = await runBuilt(['help', 'chats']);
  assert.equal(sub.code, 0, `stdout=${sub.stdout} stderr=${sub.stderr}`);
  assert.match(sub.stdout, /Usage: patch chats/);
});

test('help names the host command and no longer offers a daemon one', async () => {
  const help = await runBuilt(['--help']);
  assert.match(help.stdout, /^\s+host\b.*Host management/m);
  assert.doesNotMatch(help.stdout, /daemon/i);
  const old = await runBuilt(['daemon', 'status']);
  assert.notEqual(old.code, 0);
});

// The bare `patch` launch is the TUI; without a TTY it exits 2 with a hint. The
// point is that its own flags are parsed, not rejected as unknown options
// before that guard fires.
test('the bare launch accepts --model, --dangerously-skip-permissions and --resume', async () => {
  for (const args of [
    ['--model', 'opus', '--dangerously-skip-permissions'],
    ['--resume', 'c_01HXY'],
  ]) {
    const r = await runBuilt(args);
    assert.doesNotMatch(r.stderr, /unknown option/, `stderr=${r.stderr}`);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /TTY required/);
  }
});

test('healthz --json reads the server it is pointed at', async () => {
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/api/healthz' ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, version: '1.2.3', gitSha: 'abc' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const addr = server.address();
    if (!addr || typeof addr !== 'object') throw new Error('no addr');
    const r = await runBuilt(['healthz', '--server', `http://127.0.0.1:${addr.port}`, '--json']);
    assert.equal(r.code, 0, `stderr=${r.stderr}`);
    const parsed = JSON.parse(r.stdout) as { ok: boolean; version: string };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.version, '1.2.3');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
