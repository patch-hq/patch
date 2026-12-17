import { describe, expect, it } from 'vitest';
import { MIGRATION_MODULES } from '../../src/migration/modules.js';
import { migratedDb } from '../db/helpers.js';
import { allPlanProblems } from '../db/plan-check.js';
import { dir } from './fixture.js';

describe('query plans', () => {
  it('reads no whole table in any statement of the import', async () => {
    await Promise.all(MIGRATION_MODULES.map((url) => import(url)));
    expect(allPlanProblems(migratedDb(dir.file()), 'import')).toEqual([]);
  });
});
