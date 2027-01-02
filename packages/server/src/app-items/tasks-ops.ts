// The database work of app tasks: one row for each round of work in the chat of an app's item.

import { defineOps, defineStatements, type Params } from '../db/registry.js';
import type { Tx } from '../db/tx.js';
import type { Round } from './rounds.js';

export interface StoredTask extends Round {
  taskId: string;
  appId: string;
  itemId: string;
  chatId: string;
  /** Counts the item's rounds from 1. */
  round: number;
  /** When the status was recorded; never earlier than that of a task recorded before it. */
  statusAt: number;
}

/** A task with the words of its message, which the record keeps; null once its chat is gone. */
export type ReadTask = StoredTask & { message: string | null };

export interface TaskQuery {
  appId: string;
  chatId?: string | undefined;
  state?: string | undefined;
  /** Only tasks whose status was recorded at or after this. */
  since: number;
}

/** The last task of the page before. */
export interface TaskCursor {
  at: number;
  taskId: string;
}

const COLUMNS = `t.task_id AS taskId, t.app_id AS appId, t.item_id AS itemId, t.chat_id AS chatId, t.round,
  t.state, t.ended, t.result, t.reason, t.offline, t.after_turn AS afterTurn, t.after_seq AS afterSeq,
  t.after_at AS afterAt, t.last_turn AS lastTurn, t.through, t.said,
  t.status_at AS statusAt`;

const WITH_MESSAGE = `SELECT ${COLUMNS}, CASE WHEN c.status <> 'deleted'
    THEN json_extract(e.body, '$.content') END AS message
  FROM app_tasks t
  LEFT JOIN chats c ON c.chat_id = t.chat_id
  LEFT JOIN events e ON e.chat_id = t.chat_id AND e.seq = t.said`;

/** A statement for each set of filters, so that each reads its own index in order. */
const FILTERS = {
  all: '',
  chat: 'AND t.chat_id = :chatId',
  state: 'AND t.state = :state',
  chatState: 'AND t.chat_id = :chatId AND t.state = :state',
} as const;
type Filter = keyof typeof FILTERS;

const perFilter = (sql: (where: string) => string): Record<Filter, string> =>
  Object.fromEntries(
    Object.entries(FILTERS).map(([name, more]) => [
      name,
      sql(`t.app_id = :appId ${more} AND t.status_at >= :since`),
    ]),
  ) as Record<Filter, string>;

const S = defineStatements('appTasks', {
  latest: `SELECT ${COLUMNS} FROM app_tasks t
    WHERE t.app_id = :appId AND t.item_id = :itemId ORDER BY t.round DESC LIMIT 1`,
  get: `${WITH_MESSAGE} WHERE t.task_id = :taskId AND t.app_id = :appId`,
  newest: 'SELECT max(status_at) AS at FROM app_tasks WHERE app_id = :appId',
  put: `INSERT INTO app_tasks (task_id, app_id, item_id, chat_id, round, state, ended, result, reason, offline,
      after_turn, after_seq, after_at, last_turn, through, said, status_at)
    VALUES (:taskId, :appId, :itemId, :chatId, :round, :state, :ended, :result, :reason, :offline,
      :afterTurn, :afterSeq, :afterAt, :lastTurn, :through, :said, :statusAt)
    ON CONFLICT (task_id) DO UPDATE SET state = excluded.state, ended = excluded.ended, result = excluded.result, reason = excluded.reason,
      offline = excluded.offline, last_turn = excluded.last_turn, through = excluded.through, said = excluded.said, status_at = excluded.status_at`,
  owe: 'UPDATE a2a_push SET owed = owed + 1 WHERE task_id = :taskId',
  forgetItemPush: `DELETE FROM a2a_push WHERE task_id IN
    (SELECT task_id FROM app_tasks WHERE app_id = :appId AND item_id = :itemId)`,
  forgetAppPush: `DELETE FROM a2a_push WHERE task_id IN
    (SELECT task_id FROM app_tasks WHERE app_id = :appId)`,
  forgetItem: 'DELETE FROM app_tasks WHERE app_id = :appId AND item_id = :itemId',
  forgetApp: 'DELETE FROM app_tasks WHERE app_id = :appId',
});
const PAGE = defineStatements(
  'appTasks.page',
  perFilter(
    (where) => `${WITH_MESSAGE} WHERE ${where} AND (t.status_at, t.task_id) < (:at, :taskId)
      ORDER BY t.status_at DESC, t.task_id DESC LIMIT :n`,
  ),
);
const COUNT = defineStatements(
  'appTasks.count',
  perFilter((where) => `SELECT count(*) AS n FROM app_tasks t WHERE ${where}`),
);

const FIRST: TaskCursor = { at: Number.MAX_SAFE_INTEGER, taskId: '' };

function filtered({ appId, chatId, state, since }: TaskQuery): [Filter, Params] {
  const params: Params = { appId, since };
  if (chatId !== undefined) params['chatId'] = chatId;
  if (state !== undefined) params['state'] = state;
  if (chatId !== undefined) return [state === undefined ? 'chat' : 'chatState', params];
  return [state === undefined ? 'all' : 'state', params];
}

const taskOf = <T extends StoredTask>(row: unknown): T => {
  const task = row as T & { result: string | null };
  return {
    ...task,
    offline: Boolean(task.offline),
    result: task.result === null ? null : JSON.parse(task.result),
  };
};

export const APP_TASKS = defineOps('appTasks', {
  latest: (tx, p: { appId: string; itemId: string }): StoredTask | null => {
    const row = tx.get(S.latest, p);
    return row ? taskOf<StoredTask>(row) : null;
  },
  get: (tx, p: { appId: string; taskId: string }): ReadTask | null => {
    const row = tx.get(S.get, p);
    return row ? taskOf<ReadTask>(row) : null;
  },
  page: (tx: Tx, p: TaskQuery & { after: TaskCursor | null; limit: number }) => {
    const [filter, params] = filtered(p);
    const rows = tx.all(PAGE[filter], { ...params, ...(p.after ?? FIRST), n: p.limit + 1 });
    return {
      tasks: rows.slice(0, p.limit).map((row) => taskOf<ReadTask>(row)),
      more: rows.length > p.limit,
      total: tx.get(COUNT[filter], params)!['n'] as number,
    };
  },
  put: (tx, { now, ...task }: Omit<StoredTask, 'statusAt'> & { now: number }) => {
    const newest = (tx.get(S.newest, { appId: task.appId })!['at'] as number | null) ?? 0;
    tx.run(S.put, {
      ...task,
      offline: Number(task.offline),
      result: task.result && JSON.stringify(task.result),
      statusAt: Math.max(now, newest),
    });
    tx.run(S.owe, { taskId: task.taskId });
  },
  forget: (tx, { appId, itemId }: { appId: string; itemId: string | null }) => {
    if (itemId === null) {
      tx.run(S.forgetAppPush, { appId });
      tx.run(S.forgetApp, { appId });
    } else {
      tx.run(S.forgetItemPush, { appId, itemId });
      tx.run(S.forgetItem, { appId, itemId });
    }
  },
});
