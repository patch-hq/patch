import { describe, expect, it } from 'vitest';
import { registeredStatements } from '../../src/db/registry.js';
import './fixture.js';
import { allPlanProblems, planProblems } from './plan-check.js';
import { migratedDb, useTempDir } from './helpers.js';

const dir = useTempDir();

describe('query plans', () => {
  it('reads no whole table in any registered statement', () => {
    const db = migratedDb(dir.file());
    expect(registeredStatements().length).toBeGreaterThan(0);
    expect(allPlanProblems(db)).toEqual([]);
  });

  it('would catch a table scan, and an index walk with no LIMIT', () => {
    const db = migratedDb(dir.file());
    expect(planProblems(db, 'x', 'SELECT * FROM side WHERE json = :j')).toHaveLength(1);
    expect(planProblems(db, 'x', 'SELECT chat_id FROM chats ORDER BY chat_id')).toHaveLength(1);
    expect(planProblems(db, 'x', 'SELECT chat_id FROM chats ORDER BY chat_id LIMIT 5')).toEqual([]);
  });
});
