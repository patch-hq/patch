import { describe, expect, it } from 'vitest';
import { RECORD_MODULES } from '../../src/record-modules.js';
import { allPlanProblems } from '../db/plan-check.js';
import { migratedDb, useTempDir } from '../db/helpers.js';

const dir = useTempDir();

describe('query plans', () => {
  it('reads no whole table in any statement of the record or the roster', async () => {
    await Promise.all(RECORD_MODULES.map((url) => import(url)));
    const db = migratedDb(dir.file());
    db.exec('CREATE INDEX IF NOT EXISTS msg_key_by_role_ts ON msg_key (role, ts)');
    expect(allPlanProblems(db, 'record')).toEqual([]);
    expect(allPlanProblems(db, 'roster')).toEqual([]);
  });
});
