import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  emptyRecord,
  readRecord,
  updateRecord,
  updateRecordPath,
} from '../../src/update/record.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'update-record-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const said: string[] = [];
const report = (m: string) => said.push(m);
beforeEach(() => said.splice(0));

describe('the update record', () => {
  it('a host with none has no history', () => {
    expect(readRecord(home, report)).toEqual(emptyRecord());
    expect(said).toEqual([]);
  });

  it('keeps what was written', async () => {
    await updateRecord(home, report, (r) => ({ ...r, wanted: '2.0.0', attempts: 3 }));
    expect(readRecord(home, report)).toMatchObject({ v: 1, wanted: '2.0.0', attempts: 3 });
  });

  it('a damaged file is reported, set aside, and read as empty, never thrown', () => {
    writeFileSync(updateRecordPath(home), '{ not json');
    expect(readRecord(home, report)).toEqual(emptyRecord());
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('unreadable');
    expect(existsSync(updateRecordPath(home))).toBe(false);
    expect(readdirSync(home).some((n) => n.startsWith('update.json.corrupt-'))).toBe(true);
  });

  it('a file that parses but is not a record is treated the same way', () => {
    writeFileSync(updateRecordPath(home), JSON.stringify({ hello: 1 }));
    expect(readRecord(home, report)).toEqual(emptyRecord());
    expect(said).toHaveLength(1);
  });

  it('two writers at once both land', async () => {
    await Promise.all(
      Array.from({ length: 8 }, () =>
        updateRecord(home, report, (r) => ({ ...r, attempts: r.attempts + 1 })),
      ),
    );
    expect(readRecord(home, report).attempts).toBe(8);
    expect(existsSync(`${updateRecordPath(home)}.lock`)).toBe(false);
  });

  it('a lock left by a writer that died does not block the next one', async () => {
    const lock = `${updateRecordPath(home)}.lock`;
    mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    await updateRecord(home, report, (r) => ({ ...r, attempts: 1 }));
    expect(readRecord(home, report).attempts).toBe(1);
  });
});
