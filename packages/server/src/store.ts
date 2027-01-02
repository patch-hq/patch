// What the server keeps for an account: the record, the roster and search, over one database. Callers hold the
// Store and never a database, a worker or a file.

import { join } from 'node:path';
import type { Logger } from 'pino';
import { Database, exitOnFatal } from './db/database.js';
import { moduleUrls } from './db/module-url.js';
import { RECORD_MODULES } from './record-modules.js';
import { RecordStore } from './record-store.js';
import { Roster } from './roster.js';
import { Search } from './search.js';

const SEARCH_MODULE = moduleUrls(join(import.meta.dirname, 'db'), import.meta.filename, [
  'search-ops',
])[0]!;

const NEEDS_YOU_MODULE = moduleUrls(
  join(import.meta.dirname, 'notifications'),
  import.meta.filename,
  ['needs-you-ops'],
)[0]!;

const APP_TASKS_MODULE = moduleUrls(join(import.meta.dirname, 'app-items'), import.meta.filename, [
  'tasks-ops',
])[0]!;

const A2A_PUSH_MODULE = moduleUrls(join(import.meta.dirname, 'a2a'), import.meta.filename, [
  'push-ops',
])[0]!;

const OLD_CHAT_LOGS_MODULE = moduleUrls(
  join(import.meta.dirname, 'upgrades'),
  import.meta.filename,
  ['old-chat-log-ops'],
)[0]!;

/** Every module a worker of the account database loads. */
export const STORE_MODULES = [
  ...RECORD_MODULES,
  SEARCH_MODULE,
  NEEDS_YOU_MODULE,
  APP_TASKS_MODULE,
  A2A_PUSH_MODULE,
  OLD_CHAT_LOGS_MODULE,
];

export const DATABASE_FILE = 'patch.db';
/** Where blob bodies live, under the account folder. */
export const BLOBS_DIR = join('chat-logs', 'blobs');

export interface Store {
  readonly db: Database;
  readonly records: RecordStore;
  readonly roster: Roster;
  readonly search: Search;
  close(): Promise<void>;
}

export interface StoreOptions {
  accountDir: string;
  logger: Logger;
  now?: () => number;
  /** Reader threads; the database's own default when absent. */
  readers?: number;
}

/** Opens the account's database, creating or upgrading it. A worker that dies stops the process. */
export async function openStore(opts: StoreOptions): Promise<Store> {
  const db = await Database.open({
    path: join(opts.accountDir, DATABASE_FILE),
    modules: STORE_MODULES,
    ...(opts.readers !== undefined ? { readers: opts.readers } : {}),
    onFatal: exitOnFatal(opts.logger),
  });
  return {
    db,
    records: new RecordStore({
      db,
      blobDir: join(opts.accountDir, BLOBS_DIR),
      logger: opts.logger.child({ component: 'records' }),
    }),
    roster: new Roster(db, opts.now),
    search: new Search(db),
    close: () => db.close(),
  };
}
