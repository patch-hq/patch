import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UdsClient } from '../src/transport/uds.js';
import { writeCredential } from '../src/auth.js';
import { runCli } from './helpers/runCli.js';

describe('UdsClient.stream', () => {
  it('reads ndjson lines, authenticates with the local key, and stops when told', async () => {
    const sock = join(mkdtempSync(join(tmpdir(), 'patch-uds-')), 's.sock');
    let auth = '';
    const srv = createServer((req, res) => {
      auth = String(req.headers.authorization);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"type":"a"}\n{"type":"b"}\n{"ty');
      setTimeout(() => res.write('pe":"c"}\n'), 20);
    });
    await new Promise<void>((r) => srv.listen(sock, r));
    const got: unknown[] = [];
    await new UdsClient({ socketPath: sock, bearer: 'k' }).stream('/server-events', (l) => {
      got.push(l);
      return got.length < 3;
    });
    srv.closeAllConnections();
    srv.close();
    assert.equal(auth, 'Bearer k');
    assert.deepEqual(got, [{ type: 'a' }, { type: 'b' }, { type: 'c' }]);
  });

  it('rejects a non-2xx answer with the daemon message', async () => {
    const sock = join(mkdtempSync(join(tmpdir(), 'patch-uds-')), 's.sock');
    const srv = createServer((_q, res) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end('{"error":"link_offline","message":"link is offline"}');
    });
    await new Promise<void>((r) => srv.listen(sock, r));
    await assert.rejects(
      new UdsClient({ socketPath: sock, bearer: 'k' }).stream('/server-events', () => {}),
      /link is offline/,
    );
    srv.close();
  });
});

describe('patch logs, run by a chat on a computer the person has signed in', () => {
  it("asks the host as that chat for the host's own server, and reaches no other", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-uds-'));
    const sock = join(dir, 's.sock');
    const seen: string[] = [];
    const host = createServer((req, res) => {
      seen.push(`${req.url} ${req.headers.authorization}`);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.end('{"type":"notify"}\n');
    });
    await new Promise<void>((r) => host.listen(sock, r));
    const server = 'http://127.0.0.1:1';
    const env = {
      ...process.env,
      PATCH_HOME: dir,
      PATCH_SERVER_URL: server,
      PATCH_HOST_SOCKET: sock,
      PATCH_CHAT_BEARER: 'chat.c1.mac',
    };
    const prev = process.env['PATCH_HOME'];
    process.env['PATCH_HOME'] = dir;
    writeCredential('aGVhZA.e30.c2ln', server);
    if (prev === undefined) delete process.env['PATCH_HOME'];
    else process.env['PATCH_HOME'] = prev;
    try {
      const own = await runCli(['logs', '--server', server, '--limit', '1', '--json'], env);
      assert.equal(own.code, 0, own.stdout + own.stderr);
      assert.deepEqual(seen, ['/server-events Bearer chat.c1.mac']);
      const other = await runCli(['logs', '--server', 'http://127.0.0.1:2', '--json'], env);
      assert.equal(other.code, 1);
      assert.match(other.stdout, /may not use the person's/);
      assert.equal(seen.length, 1);
    } finally {
      host.close();
    }
  });
});
