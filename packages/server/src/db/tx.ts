// What an op sees: the connection, reachable only through registered statements, prepared once each.

import type { StatementSync } from 'node:sqlite';
import { statementSql, type Params } from './registry.js';
import type { Sqlite } from './sqlite.js';

export type Row = Record<string, unknown>;

export class Tx {
  private readonly prepared = new Map<string, StatementSync>();

  constructor(readonly db: Sqlite) {}

  private statement(name: string): StatementSync {
    let statement = this.prepared.get(name);
    if (!statement) {
      statement = this.db.prepare(statementSql(name));
      this.prepared.set(name, statement);
    }
    return statement;
  }

  run(name: string, params: Params = {}): { changes: number; lastInsertRowid: number } {
    const { changes, lastInsertRowid } = this.statement(name).run(params);
    return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
  }

  get(name: string, params: Params = {}): Row | undefined {
    return this.statement(name).get(params);
  }

  all(name: string, params: Params = {}): Row[] {
    return this.statement(name).all(params);
  }
}
