import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { Store } from '../../src/store.js';
import type { ChatSummary } from '@patch/wire';
import { Database } from '../../src/db/database.js';
import { RecordStore } from '../../src/record-store.js';
import { Roster } from '../../src/roster.js';
import { Search } from '../../src/search.js';
import { STORE_MODULES } from '../../src/store.js';
import { migratedDb, useTempDir } from '../db/helpers.js';

export const NOW = 1_700_000_000_000;

const dir = useTempDir();
const open: Database[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.close()));
});

export interface Said {
  chatId: string;
  role?: 'user' | 'assistant';
  content: string;
}

/** A roster and a search over one fresh database that holds `rows` and what was `said` in them. */
export async function queryRig(
  rows: ChatSummary[],
  said: Said[] = [],
): Promise<{ store: Pick<Store, 'roster' | 'search' | 'records'> }> {
  const seed = migratedDb(dir.file());
  const insert = seed.prepare('INSERT INTO chats (chat_id, row_json) VALUES (?, ?)');
  for (const r of rows) {
    insert.run(r.chatId, JSON.stringify({ ...r, projectKey: r.folder.toLowerCase() }));
  }
  const message = seed.prepare(
    `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body) VALUES (?, ?, 'main', 'chat.message', ?, 1, ?)`,
  );
  said.forEach(({ chatId, role = 'user', content }, i) => {
    message.run(
      chatId,
      i + 1,
      5000 + i,
      JSON.stringify({ type: 'chat.message', chatId, role, content, createdAt: 5000 + i }),
    );
  });
  seed.close();
  const db = await Database.open({
    path: dir.file(),
    modules: STORE_MODULES,
    onFatal: (e) => {
      throw e;
    },
  });
  open.push(db);
  return {
    store: {
      roster: new Roster(db, () => NOW),
      search: new Search(db),
      records: new RecordStore({
        db,
        blobDir: join(dir.path, 'blobs'),
        logger: { warn: () => undefined },
      }),
    },
  };
}
