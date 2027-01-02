// The request log's files: retention, the size cuts, and the stores that sit
// beside it (groups), which must stop the boot rather than read
// as empty.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { SIGNATURE_DETAIL_KEEP, verifyCheck } from '../src/jobs/webhook/check.js';
import { GroupStore } from '../src/jobs/webhook/groups.js';
import {
  REQUEST_BODY_KEEP,
  REQUEST_HEADER_KEEP,
  REQUEST_HEADERS_KEEP,
  REQUEST_LIST_BODY,
  RequestLog,
} from '../src/jobs/webhook/requests.js';

const logger = pino({ level: 'silent' });
const DAY = 86_400_000;

describe('request log', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-request-log-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const add = (log: RequestLog, at: number, body = '{}', addressId = 'a1') =>
    log.append({
      addressId,
      at,
      outcome: 'accepted',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      raw: Buffer.from(body),
      reached: [],
    });

  it('keeps arrival order for requests that land in the same millisecond', () => {
    const log = new RequestLog(dir, logger, () => 1_000_000, 30);
    const ids = Array.from({ length: 50 }, () => add(log, 1_000_000).id);
    expect([...ids].sort()).toEqual(ids);
  });

  it('keeps no body of a rejected request, and bounds its headers', async () => {
    const log = new RequestLog(dir, logger, () => 1_000_000, 30);
    const entry = log.append({
      addressId: 'a1',
      at: 1_000_000,
      outcome: 'rejected',
      rejected: { code: 'mismatch' },
      method: 'POST',
      headers: {
        'x-huge': 'h'.repeat(REQUEST_HEADER_KEEP * 4),
        ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`x-${i}`, 'v'])),
      },
      raw: Buffer.from('b'.repeat(200_000)),
      reached: [],
    });
    expect(entry.body).toBe('');
    expect(entry.bodyTruncated).toBe(true);
    expect(entry.bodyBytes).toBe(200_000);
    expect(entry.headers['x-huge']).toHaveLength(REQUEST_HEADER_KEEP);
    expect(Object.keys(entry.headers)).toHaveLength(REQUEST_HEADERS_KEEP);
    expect(log.get(entry.id)).toEqual(entry);
  });

  it('a rejected signature carries the start of what was signed, not the body whole', () => {
    const check = {
      type: 'signature',
      header: 'x-sig',
      hash: 'sha256',
      encoding: 'hex',
    } as Parameters<typeof verifyCheck>[0];
    const raw = Buffer.from('z'.repeat(1_000_000));
    const verdict = verifyCheck(
      check,
      'secret',
      {
        method: 'POST',
        url: 'http://x/',
        headers: { 'x-sig': 'f'.repeat(10_000) },
        query: {},
        body: '',
        raw,
      },
      0,
    );
    if (verdict.ok || !verdict.signature) throw new Error('expected a signature mismatch');
    expect(verdict.signature.signedText).toHaveLength(SIGNATURE_DETAIL_KEEP);
    expect(verdict.signature.received).toHaveLength(SIGNATURE_DETAIL_KEEP);
  });

  it('a flood of rejected requests leaves an address under its bound, newest kept with every accepted one', async () => {
    const bound = 64 * 1024;
    const log = new RequestLog(dir, logger, () => 0, 30, bound);
    const bytes = (): number => {
      const d = join(dir, 'webhook-requests', 'a1');
      return readdirSync(d).reduce((sum, f) => sum + statSync(join(d, f)).size, 0);
    };
    const start = Date.UTC(2026, 5, 1, 23, 59, 0);
    let last = '';
    const accepted = add(log, start).id;
    const raw = Buffer.from('x'.repeat(100_000));
    // Across midnight, so both whole days and the lines of one day are dropped.
    for (let i = 0; i < 1200; i++) {
      last = log.append({
        addressId: 'a1',
        at: start + i * 100,
        outcome: 'rejected',
        rejected: { code: 'missing' },
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        raw,
        reached: [],
      }).id;
      expect(bytes()).toBeLessThanOrEqual(bound);
    }
    const page = await log.read([{ id: 'a1', name: 'A' }], { last: 100 });
    expect(page.requests[0]?.id).toBe(last);
    expect(page.total).toBeGreaterThan(10);
    expect(page.total).toBeLessThan(1200);
    // Whoever has only the address pushes out nothing it accepted.
    expect(page.requests.at(-1)?.id).toBe(accepted);
    expect(page.requests.slice(0, -1).every((r) => r.body === '')).toBe(true);
  });

  it('sweeps what is older than the retention and keeps the rest, by line', async () => {
    const now = Date.UTC(2026, 5, 30, 12, 0, 0);
    const log = new RequestLog(dir, logger, () => now, 30);
    const old = add(log, now - 45 * DAY);
    // Same UTC day as the cutoff, one line before it and one after.
    const before = add(log, now - 30 * DAY - 60_000);
    const after = add(log, now - 30 * DAY + 60_000);
    const recent = add(log, now - DAY);
    expect(log.sweep()).toBe(2);
    expect(log.get(old.id)).toBeNull();
    expect(log.get(before.id)).toBeNull();
    expect(log.get(after.id)?.id).toBe(after.id);
    expect(log.get(recent.id)?.id).toBe(recent.id);
    // Emptied day files and directories are removed.
    const files = readdirSync(join(dir, 'webhook-requests', 'a1'));
    expect(files).toHaveLength(2);
    const page = await log.read([{ id: 'a1', name: 'A' }], {});
    expect(page.total).toBe(2);
    // Nothing left: the address's folder goes.
    expect(new RequestLog(dir, logger, () => now + 400 * DAY, 30).sweep()).toBe(2);
    expect(existsSync(join(dir, 'webhook-requests', 'a1'))).toBe(false);
  });

  it('refuses a retention that is not a whole number of days', () => {
    expect(() => new RequestLog(dir, logger, () => 0, 0)).toThrow(/requestRetentionDays/);
    expect(() => new RequestLog(dir, logger, () => 0, 1.5)).toThrow(/requestRetentionDays/);
  });

  it('keeps 256 KB of a body, says so, and cuts a list to 2 KB', async () => {
    const log = new RequestLog(dir, logger, () => 1_000_000, 30);
    const e = add(log, 1_000_000, 'y'.repeat(REQUEST_BODY_KEEP + 500));
    expect(e.body).toHaveLength(REQUEST_BODY_KEEP);
    expect(e.bodyTruncated).toBe(true);
    expect(e.bodyBytes).toBe(REQUEST_BODY_KEEP + 500);
    const [one] = (await log.read([{ id: 'a1', name: 'A' }], {})).requests;
    expect(one?.body).toHaveLength(REQUEST_LIST_BODY);
    expect(log.get(e.id)?.body).toHaveLength(REQUEST_BODY_KEEP);
  });

  it('skips a damaged line loudly and reads the rest', async () => {
    const warnings: unknown[] = [];
    const log = new RequestLog(
      dir,
      { ...logger, warn: (o: unknown) => warnings.push(o) } as never,
      () => 5,
      30,
    );
    const e = add(log, 5);
    const file = join(dir, 'webhook-requests', 'a1', '1970-01-01.jsonl');
    writeFileSync(file, `not json\n${JSON.stringify(e)}\n`, 'utf8');
    expect((await log.read([{ id: 'a1', name: 'A' }], {})).total).toBe(1);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('never takes an address id that is a path', () => {
    const log = new RequestLog(dir, logger, () => 5, 30);
    expect(() => add(log, 5, '{}', '../x')).toThrow(/invalid address id/);
  });
});

describe('groups and access files', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-webhook-files-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('groups are written whole and read back; names are unique ignoring case', () => {
    const g = new GroupStore(dir, logger, () => 7);
    g.create('g_1', 'Personal messages');
    expect(() => g.create('g_2', 'personal MESSAGES')).toThrow(/already exists/);
    g.rename('g_1', 'Mine');
    expect(new GroupStore(dir, logger, () => 9).list()).toEqual([
      { id: 'g_1', name: 'Mine', createdAt: 7 },
    ]);
    expect(readdirSync(dir).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('a groups file that cannot be read starts with none, and one bad group goes alone', () => {
    const file = join(dir, 'webhook-groups.json');
    writeFileSync(file, 'nope');
    expect(new GroupStore(dir, logger, () => 1).list()).toEqual([]);
    const good = { id: 'g1', name: 'One', createdAt: 1 };
    writeFileSync(file, JSON.stringify({ groups: [{ id: 'g0' }, good] }));
    expect(new GroupStore(dir, logger, () => 1).list()).toEqual([good]);
  });
});
