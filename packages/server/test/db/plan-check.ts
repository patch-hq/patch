// The query-plan rule: no statement may read a whole table. An index walk is bounded only by a LIMIT, so it
// must have one; a plain scan, never.

import { registeredStatements } from '../../src/db/registry.js';
import type { Sqlite } from '../../src/db/sqlite.js';

const TABLE_SCAN = /^SCAN (?!.*VIRTUAL TABLE)\S+(?: AS \S+)?$/;
const INDEX_SCAN = /^SCAN \S+(?: AS \S+)? USING (?:COVERING )?INDEX/;

export function planProblems(db: Sqlite, name: string, sql: string): string[] {
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  const bounded = /\bLIMIT\b/i.test(sql);
  return plan.flatMap((step) => {
    const detail = String(step.detail);
    if (TABLE_SCAN.test(detail)) return [`${name}: ${detail}`];
    if (INDEX_SCAN.test(detail) && !bounded) return [`${name}: ${detail} without LIMIT`];
    return [];
  });
}

export function allPlanProblems(db: Sqlite, owner = ''): string[] {
  return registeredStatements()
    .filter(([name]) => name.startsWith(owner))
    .flatMap(([name, sql]) => planProblems(db, name, sql));
}
