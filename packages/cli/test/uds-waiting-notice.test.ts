// A request the host puts to a person says so on stderr at once, and is not answered until the person has.

import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { UdsClient, WAITING_NOTICE } from '../src/transport/uds.js';

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => {
  mock.restoreAll();
  for (const s of servers.splice(0)) s.close();
});

async function host(asks: boolean) {
  const socketPath = join(mkdtempSync(join(tmpdir(), 'patch-uds-')), 's.sock');
  let answer: () => void = () => undefined;
  const server = createServer((req, res) => {
    req.resume();
    if (asks) res.writeProcessing();
    answer = () => res.end(JSON.stringify({ ok: true }));
    if (!asks) answer();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(socketPath, r));
  return { client: new UdsClient({ socketPath, bearer: null }), answer: () => answer() };
}

const quiet = (written: string[]) =>
  mock.method(process.stderr, 'write', (text: string | Uint8Array): boolean => {
    written.push(String(text));
    return true;
  });

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), 'timed out');
};

test('prints the notice when the host puts the request to a person, before any answer', async () => {
  const written: string[] = [];
  quiet(written);
  const { client, answer } = await host(true);
  const done = client.request('POST', '/x', {});
  await until(() => written.length > 0);
  assert.deepEqual(written, [WAITING_NOTICE]);
  answer();
  assert.deepEqual(await done, { ok: true });
  assert.ok(WAITING_NOTICE.includes('Do not send it again'));
});

test('says nothing for a request that is not put to anyone', async () => {
  const written: string[] = [];
  quiet(written);
  const { client } = await host(false);
  await client.request('POST', '/x', {});
  assert.deepEqual(written, []);
});
