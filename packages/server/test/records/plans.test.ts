import { describe, expect, it } from 'vitest';
import { RECORD_MODULES } from '../../src/record-modules.js';
import { registeredStatements } from '../../src/db/registry.js';
import { allPlanProblems } from '../db/plan-check.js';
import { migratedDb, useTempDir } from '../db/helpers.js';

const dir = useTempDir();

describe('query plans', () => {
  it('reads every sort of a section that can grow in the order of an index, never sorting it', async () => {
    await Promise.all(RECORD_MODULES.map((url) => import(url)));
    const db = migratedDb(dir.file());
    const sorted = registeredStatements().filter(
      ([name]) =>
        /^roster\.query\.(any|rest)\.(state|folder|job)\./.test(name) &&
        !name.includes('.snoozedUntil.'),
    );
    expect(sorted.length).toBeGreaterThan(30);
    for (const [name, sql] of sorted) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => String(r.detail));
      expect(
        plan.filter((d) => d.includes('TEMP B-TREE')),
        `${name}: ${plan.join(' | ')}`,
      ).toEqual([]);
    }
  });

  it('reads the chats a search found by id, however the section is sorted', async () => {
    await Promise.all(RECORD_MODULES.map((url) => import(url)));
    const db = migratedDb(dir.file());
    for (const [name, sql] of registeredStatements().filter(([n]) =>
      /^roster\.query\.(any|rest|pinned)\.ids\./.test(n),
    )) {
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => String(r.detail));
      expect(plan[0], name).toMatch(/^SEARCH chats USING INDEX sqlite_autoindex_chats_1/);
    }
  });

  it('reads no whole table in any statement of the record or the roster', async () => {
    await Promise.all(RECORD_MODULES.map((url) => import(url)));
    const db = migratedDb(dir.file());
    expect(allPlanProblems(db, 'record')).toEqual([]);
    expect(allPlanProblems(db, 'roster')).toEqual([]);
  });

  it('reads no whole table in the reminder schedule', async () => {
    await import('../../src/notifications/needs-you-ops.js');
    const db = migratedDb(dir.file());
    expect(allPlanProblems(db, 'needsYou')).toEqual([]);
  });
});
