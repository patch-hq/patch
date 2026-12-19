// Every statement and op, registered by the module that owns it. A statement can only run by its registered
// name, so the query-plan test, which walks this registry, sees all the SQL there is.

import type { SQLInputValue } from 'node:sqlite';
import type { Tx } from './tx.js';

export type Params = Record<string, SQLInputValue>;
/** Runs inside a worker: on the writer's transaction for a write, on a read snapshot for a read. */
export type Op = (tx: Tx, params: never) => unknown;
/** A registered op's name, remembering what it takes and returns. */
export type OpRef<P, R> = string & { readonly params?: P; readonly result?: R };

const statements = new Map<string, string>();
const ops = new Map<string, Op>();

function claim<T>(into: Map<string, T>, kind: string, name: string, value: T): string {
  if (into.has(name)) throw new Error(`${kind} ${name} is registered twice`);
  into.set(name, value);
  return name;
}

/** Registers `owner.key` for each entry and returns the names, to pass to `Tx`. */
export function defineStatements<K extends string>(
  owner: string,
  sql: Record<K, string>,
): Record<K, string> {
  const names = {} as Record<K, string>;
  for (const key of Object.keys(sql) as K[]) {
    names[key] = claim(statements, 'statement', `${owner}.${key}`, sql[key]);
  }
  return names;
}

export function defineOps<T extends Record<string, Op>>(
  owner: string,
  defs: T,
): { [K in keyof T]: OpRef<Parameters<T[K]>[1], ReturnType<T[K]>> } {
  const refs: Record<string, string> = {};
  for (const key of Object.keys(defs)) {
    refs[key] = claim(ops, 'op', `${owner}.${key}`, defs[key] as Op);
  }
  return refs as { [K in keyof T]: OpRef<Parameters<T[K]>[1], ReturnType<T[K]>> };
}

export function statementSql(name: string): string {
  const sql = statements.get(name);
  if (sql === undefined) throw new Error(`unknown statement ${name}`);
  return sql;
}

export function opNamed(name: string): Op {
  const op = ops.get(name);
  if (op === undefined) throw new Error(`unknown op ${name}`);
  return op;
}

export function registeredStatements(): [name: string, sql: string][] {
  return [...statements];
}

export async function loadModules(urls: string[]): Promise<void> {
  for (const url of urls) await import(url);
}
