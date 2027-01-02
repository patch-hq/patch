// The database work of push notification configs: one row for each address an app gave for a task.

import { defineOps, defineStatements } from '../db/registry.js';

export interface PushRow {
  appId: string;
  taskId: string;
  configId: string;
  /** The config as the app gave it, locked with the account's key: it carries the app's credentials. */
  sealed: string;
  /** How many changes to the task it has not been told of; 0 when it has them all. */
  owed: number;
}

const COLUMNS = 'app_id AS appId, task_id AS taskId, config_id AS configId, sealed, owed';
const ONE = 'task_id = :taskId AND config_id = :configId AND app_id = :appId';

const S = defineStatements('a2aPush', {
  ofTask: `SELECT ${COLUMNS} FROM a2a_push WHERE task_id = :taskId AND app_id = :appId ORDER BY config_id LIMIT :n`,
  one: `SELECT ${COLUMNS} FROM a2a_push WHERE ${ONE}`,
  owed: `SELECT ${COLUMNS} FROM a2a_push WHERE owed > 0`,
  put: `INSERT INTO a2a_push (app_id, task_id, config_id, sealed, owed)
    VALUES (:appId, :taskId, :configId, :sealed, 0)
    ON CONFLICT (task_id, config_id) DO UPDATE SET sealed = excluded.sealed`,
  drop: `DELETE FROM a2a_push WHERE ${ONE}`,
  told: `UPDATE a2a_push SET owed = owed - :owed WHERE ${ONE}`,
});

type Key = Pick<PushRow, 'appId' | 'taskId' | 'configId'>;

export const A2A_PUSH = defineOps('a2aPush', {
  ofTask: (tx, p: { appId: string; taskId: string; n: number }) => tx.all(S.ofTask, p) as never,
  one: (tx, p: Key) => (tx.get(S.one, p) ?? null) as never,
  owed: (tx, _all: null) => tx.all(S.owed) as never,
  /** False when the task has `most` configs already and this is not one of them. */
  put: (tx, { most, ...p }: Key & { sealed: string; most: number }): boolean => {
    const { appId, taskId, configId } = p;
    const held = tx.all(S.ofTask, { appId, taskId, n: most });
    if (held.length === most && !held.some((r) => r['configId'] === configId)) return false;
    tx.run(S.put, p);
    return true;
  },
  drop: (tx, p: Key) => tx.run(S.drop, p).changes,
  told: (tx, p: Key & { owed: number }) => tx.run(S.told, p).changes,
});
