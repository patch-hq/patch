// A request the host puts to a person says so on stderr at once, and is not answered until the person has.

import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { UdsClient, WAITING_NOTICE } from '../src/transport/uds.js';

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => {
  vi.restoreAllMocks();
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

it('prints the notice when the host puts the request to a person, before any answer', async () => {
  const written: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(
    (text) => void written.push(String(text)) || true,
  );
  const { client, answer } = await host(true);
  const done = client.request('POST', '/x', {});
  await vi.waitFor(() => expect(written).toEqual([WAITING_NOTICE]));
  answer();
  expect(await done).toEqual({ ok: true });
  expect(WAITING_NOTICE).toContain('Do not send it again');
});

it('says nothing for a request that is not put to anyone', async () => {
  const written: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(
    (text) => void written.push(String(text)) || true,
  );
  const { client } = await host(false);
  await client.request('POST', '/x', {});
  expect(written).toEqual([]);
});
