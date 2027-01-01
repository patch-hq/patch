// The file of open requests: written with a version, and one written before it had a version is read once.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readOpenRequests, writeOpenRequests, type OpenRequest } from '../src/permission/kept.js';

const kept: OpenRequest = {
  ev: {
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId: 'r1',
    request: { tool: 'Bash', args: { command: 'ls' } },
    seq: 1,
    branchId: 'main',
  },
  since: 1_700_000_000_000,
  heldBy: 'c1',
  callId: 'call-1',
};

const file = (dir: string): string => join(dir, 'open-requests.json');

it('writes a version, and reads back what it wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-kept-'));
  writeOpenRequests(dir, [kept]);
  expect(JSON.parse(readFileSync(file(dir), 'utf8'))).toMatchObject({ version: 2 });
  expect(readOpenRequests(dir)).toEqual([kept]);
});

it('reads the list an earlier host wrote, and the next write gives it a version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-kept-'));
  writeFileSync(file(dir), JSON.stringify([kept]));
  expect(readOpenRequests(dir)).toEqual([kept]);
  writeOpenRequests(dir, readOpenRequests(dir));
  expect(JSON.parse(readFileSync(file(dir), 'utf8'))).toMatchObject({ version: 2 });
});

it('throws on a file it cannot read rather than lose a request', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-kept-'));
  writeFileSync(file(dir), JSON.stringify({ version: 3, requests: [kept] }));
  expect(() => readOpenRequests(dir)).toThrow();
  writeFileSync(file(dir), '{not json');
  expect(() => readOpenRequests(dir)).toThrow();
});

it('is removed once nothing is open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-kept-'));
  writeOpenRequests(dir, [kept]);
  writeOpenRequests(dir, []);
  expect(() => readFileSync(file(dir))).toThrow();
});
