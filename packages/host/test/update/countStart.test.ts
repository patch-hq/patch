// The judge that runs first in a new build's program file (spec/02 § Updating): what it writes
// at each start, when it puts the old version back, and what it never lets stop a host.

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countStart, MAX_STARTS } from '../../src/update/countStart.js';
import { isPlainVersion } from '../../src/update/current.js';
import {
  emptyRecord,
  readRecord,
  updateRecord,
  type UpdateRecord,
} from '../../src/update/record.js';

let home: string;
const said: string[] = [];
const report = (m: string) => said.push(m);
const record = () => readRecord(home, report);
const current = () => readlinkSync(join(home, 'current')).split('/').pop();

const attempt = (over: Partial<NonNullable<UpdateRecord['attempt']>> = {}): UpdateRecord => ({
  ...emptyRecord(),
  attempt: {
    id: 'a1',
    from: '1.0.0',
    to: '1.0.1',
    startedAt: 0,
    phase: 'restart',
    starts: 0,
    ...over,
  },
});

beforeEach(async () => {
  said.length = 0;
  home = mkdtempSync(join(tmpdir(), 'count-start-'));
  for (const v of ['1.0.0', '1.0.1']) mkdirSync(join(home, 'versions', v), { recursive: true });
  symlinkSync(join(home, 'versions', '1.0.1'), join(home, 'current'));
  await updateRecord(home, report, () => attempt());
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the starts of a build that has not become ready', () => {
  it('counts each one and lets it go on', () => {
    for (let i = 1; i <= MAX_STARTS; i++) {
      expect(countStart(home, '1.0.1', report)).toBe('start');
      expect(record().attempt?.starts).toBe(i);
    }
    expect(current()).toBe('1.0.1');
  });

  it('puts the old version back at the start after the last one, and records why', () => {
    for (let i = 0; i < MAX_STARTS; i++) countStart(home, '1.0.1', report);
    expect(countStart(home, '1.0.1', report, 99)).toBe('put-back');
    expect(current()).toBe('1.0.0');
    const rec = record();
    expect(rec.attempt).toBeUndefined();
    expect(rec.outcome).toMatchObject({
      result: 'rolled-back',
      kind: 'permanent',
      code: 'probation',
      version: '1.0.1',
      at: 99,
    });
  });
});

describe('a start that is not the attempt’s build', () => {
  it('changes nothing', () => {
    const before = readFileSync(join(home, 'update.json'), 'utf8');
    expect(countStart(home, '1.0.0', report)).toBe('start');
    expect(readFileSync(join(home, 'update.json'), 'utf8')).toBe(before);
  });
});

describe('what never stops a host from starting', () => {
  it('a damaged record is set aside, said so, and the start goes on', () => {
    writeFileSync(join(home, 'update.json'), 'garbage');
    expect(countStart(home, '1.0.1', report)).toBe('start');
    expect(said.join('\n')).toContain('unreadable');
  });

  it('a record lock held by someone else is said, and the start goes on', () => {
    mkdirSync(join(home, 'update.json.lock'));
    expect(countStart(home, '1.0.1', report)).toBe('start');
    expect(said.join('\n')).toContain('could not judge this start');
  });

  it.each([
    ['a folder that is gone', '0.0.1'],
    ['a name that is a path', '../../etc'],
    ['a name that climbs out of versions/', '1.0.0/../../x'],
  ])('%s is never put back to: the build stays, loudly', async (_n, from) => {
    await updateRecord(home, report, () => attempt({ from, starts: MAX_STARTS }));
    expect(countStart(home, '1.0.1', report)).toBe('start');
    expect(current()).toBe('1.0.1');
    expect(said.join('\n')).toContain('cannot put');
  });
});

describe('what counts as a plain version', () => {
  it.each(['1.0.0', '1.2.1593', '2.0.0-rc.1', '1.0.0+build.5'])('%s is', (v) => {
    expect(isPlainVersion(v)).toBe(true);
  });
  it.each(['', '..', '1.0', '1.0.0/..', '/abs', '1.0.0\n', 'latest', 5])('%s is not', (v) => {
    expect(isPlainVersion(v)).toBe(false);
  });
});
