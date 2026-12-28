import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { Allowances } from '../../src/permissions/allowances.js';

let path: string;
const logger = { error: vi.fn() };
const load = () => new Allowances(path, logger);

beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), 'allowances-')), 'always-allowed.json');
  logger.error.mockClear();
});

it('keeps what was allowed across a restart, one area at a time', () => {
  load().allow('c1', 'jobs');
  const again = load();
  expect(again.allows('c1', 'jobs')).toBe(true);
  expect(again.allows('c1', 'account')).toBe(false);
  expect(again.allows('c2', 'jobs')).toBe(false);
});

it('drops a chat with its last area, and a deleted chat whole', () => {
  const a = load();
  a.allow('c1', 'jobs');
  a.allow('c2', 'jobs');
  a.allow('c2', 'webhooks');
  expect(a.remove('c1', 'jobs')).toBe(true);
  expect(a.remove('c1', 'jobs')).toBe(false);
  a.forget('c2');
  expect(a.list()).toEqual([]);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({});
});

it.each(['{ torn', '{"c1":["everything"]}', '[]x'])(
  'allows nothing, and says so, when the file reads %s',
  (text) => {
    writeFileSync(path, text);
    const a = load();
    expect(a.list()).toEqual([]);
    expect(logger.error).toHaveBeenCalledOnce();
    a.allow('c1', 'jobs');
    expect(load().allows('c1', 'jobs')).toBe(true);
  },
);
