// Tests for shared command helpers in src/commands/_common.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { Readable } from 'node:stream';

import { buildPath } from '@patch/wire/control';
import { errorMessage, listAccountChats, parseLimit, secretFrom } from '../src/commands/_common.js';
import { needsPerson } from '@patch/wire';
import { RestClient, RestError } from '../src/transport/rest.js';
import { UdsError } from '../src/transport/uds.js';

// Single shared --limit contract across every command that accepts --limit
// (history, logs, jobs runs, jobs hooks, hooks tail). Regression guard for
// G1-d2/d3/d4 — non-numeric, zero, and negative all rejected identically.
test('parseLimit: accepts a positive integer', () => {
  assert.equal(parseLimit('5'), 5);
  assert.equal(parseLimit('200'), 200);
});

test('parseLimit: rejects non-numeric, zero, and negative with one message + the bad value', () => {
  for (const bad of ['abc', '0', '-5', '1.5', '']) {
    assert.throws(
      () => parseLimit(bad),
      (err: unknown) =>
        err instanceof Error && err.message === `--limit must be a positive integer (got ${bad})`,
      `expected parseLimit(${JSON.stringify(bad)}) to throw the canonical message`,
    );
  }
});

test('errorMessage: RestError with body.error and body.message concatenates', () => {
  const err = new RestError(
    404,
    {
      error: 'folder_not_found',
      message: 'folder does not exist on the host: /tmp/x',
    },
    'Not Found',
    true,
  );
  assert.equal(errorMessage(err), 'folder_not_found: folder does not exist on the host: /tmp/x');
});

test('errorMessage: RestError with only body.error returns error', () => {
  const err = new RestError(400, { error: 'bad_request' }, 'Bad Request', true);
  assert.equal(errorMessage(err), 'bad_request');
});

test('errorMessage: RestError with only body.message returns message', () => {
  const err = new RestError(400, { message: 'oops' }, 'Bad Request', true);
  assert.equal(errorMessage(err), 'oops');
});

test('archived filter: the host socket takes scope, REST takes archived, junk is refused', async () => {
  const asked: string[] = [];
  const uds = {
    kind: 'uds',
    call: async (
      entry: Parameters<typeof buildPath>[0],
      input: Parameters<typeof buildPath>[1],
    ) => {
      asked.push(buildPath(entry, input));
      return { chats: [] };
    },
  } as never;
  const rest = {
    kind: 'rest',
    get: async (path: string) => {
      asked.push(path);
      return { chats: [] };
    },
  } as never;
  await listAccountChats(uds, 'only');
  await listAccountChats(uds, 'include');
  await listAccountChats(rest, 'only');
  await listAccountChats(rest, 'include');
  assert.deepEqual(asked, [
    '/internal/chats?scope=archived',
    '/internal/chats?scope=all',
    '/api/chats?archived=only',
    '/api/chats?archived=include',
  ]);
  await assert.rejects(listAccountChats(uds, 'all'), /--archived must be 'only' or 'include'/);
});

test('errorMessage: a needs_person refusal reads as its message, over REST and over the host socket', () => {
  const refusal = needsPerson('PATCH /api/settings');
  const said = `needs_person: ${refusal.message}`;
  assert.equal(errorMessage(new RestError(403, refusal, 'Forbidden', true)), said);
  assert.equal(errorMessage(new UdsError(403, refusal, 'Forbidden')), said);
});

test('a secret left out of the arguments is read from stdin, and none there is an error', async () => {
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  const pipe = (text: string): void => {
    Object.defineProperty(process, 'stdin', { value: Readable.from([text]), configurable: true });
  };
  try {
    pipe(' piped-in \n');
    assert.equal(await secretFrom(undefined, 'token'), 'piped-in');
    pipe('');
    await assert.rejects(secretFrom(undefined, 'token'), /no token given/);
  } finally {
    Object.defineProperty(process, 'stdin', stdin);
  }
  const write = process.stderr.write;
  let warned = '';
  process.stderr.write = ((s: string) => ((warned += s), true)) as typeof process.stderr.write;
  try {
    assert.equal(await secretFrom('flag', 'token'), 'flag');
  } finally {
    process.stderr.write = write;
  }
  assert.match(warned, /can be read by other users/);
});

test('a redirect is an error, so the local-admin secret never follows one', async () => {
  const reached: string[] = [];
  const servers = [307, 200].map((status) =>
    createServer((req, res) => {
      reached.push(`${status} ${String(req.headers['x-patch-local-admin'])}`);
      res.writeHead(status, status === 307 ? { location: urlOf(servers[1]!) } : {}).end('{}');
    }),
  );
  const urlOf = (s: Server): string =>
    `http://127.0.0.1:${(s.address() as { port: number }).port}/taken`;
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  try {
    const serverUrl = new URL(urlOf(servers[0]!)).origin;
    const rest = new RestClient({ serverUrl, bearer: null, localSecret: 'sealed' });
    await assert.rejects(rest.post('/api/auth/account', {}), { status: 307 });
    assert.deepEqual(reached, ['307 sealed']);
  } finally {
    for (const s of servers) s.close();
  }
});
