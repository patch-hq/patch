import { afterEach } from 'vitest';
import { Database } from '../../src/db/database.js';
import { RECORD_MODULES } from '../../src/record-modules.js';
import { RecordStore } from '../../src/record-store.js';
import { migratedDb, useTempDir } from '../db/helpers.js';

export const dir = useTempDir();
const open: Database[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
});

/**
 * The database as the step-1 schema leaves it, plus the index Search adds for `userMessages`; once that is in
 * the schema this helper drops the line.
 */
export async function openDb(): Promise<Database> {
  const seed = migratedDb(dir.file());
  seed.exec('CREATE INDEX IF NOT EXISTS msg_key_by_role_ts ON msg_key (role, ts)');
  seed.close();
  const db = await Database.open({
    path: dir.file(),
    modules: RECORD_MODULES,
    onFatal: (e) => {
      throw e;
    },
  });
  open.push(db);
  return db;
}

export const warnings: unknown[] = [];

export async function openStore(
  over: { tail?: ConstructorParameters<typeof RecordStore>[0]['tail'] } = {},
) {
  const db = await openDb();
  const store = new RecordStore({
    db,
    blobDir: dir.file('blobs'),
    logger: { warn: (...args: unknown[]) => void warnings.push(args) },
    ...over,
  });
  return { db, store };
}

export const message = (chatId: string, seq: number, over: Record<string, unknown> = {}) =>
  ({
    type: 'chat.message',
    chatId,
    role: 'assistant',
    content: `m${seq}`,
    seq,
    createdAt: 1000 + seq,
    ...over,
  }) as never;
