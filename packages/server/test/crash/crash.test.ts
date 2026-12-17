// Every durability step survives a kill -9: what was acknowledged is there after the restart, nothing is
// half done, and the database passes its own integrity check.

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { settleCutover } from '../../src/storage-boot.js';
import { DATABASE_FILE } from '../../src/store.js';
import { sealDatabases } from '../../src/server-move/seal.js';
import { IMPORT_VERIFY } from '../../src/migration/read-ops.js';
import { isCutOver } from '../../src/migration/migration.js';
import { accountFolder, message, testStore } from '../helpers/store.js';
import { crash } from './crash.js';
import pino from 'pino';
import { DatabaseSync } from '../../src/db/sqlite.js';

const logger = pino({ level: 'silent' });
const TIMEOUT = 60_000;

const integrity = (dir: string): string => {
  const db = new DatabaseSync(join(dir, DATABASE_FILE), { readOnly: true });
  try {
    return (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
      .integrity_check;
  } finally {
    db.close();
  }
};

describe('a kill at any moment', () => {
  it(
    'keeps every acknowledged append, whole batches only, and every blob its event names',
    async () => {
      const dir = accountFolder();
      const { acks } = await crash('records', dir, { killAfterAcks: 15 });
      const store = await testStore(dir);
      const page = await store.records.page('c', { limit: 500 });
      const seqs = (page.entries as unknown as Array<{ seq: number }>).map((e) => e.seq);
      expect(Math.max(...seqs)).toBeGreaterThanOrEqual(acks.at(-1)!);
      expect(seqs.length % 20).toBe(0);
      expect(new Set(seqs).size).toBe(seqs.length);
      for (const e of page.entries as unknown as Array<{ result?: { $blob?: string } }>) {
        const sha = e.result?.$blob;
        if (sha)
          expect(existsSync(join(dir, 'chat-logs', 'blobs', sha.slice(0, 2), sha.slice(2)))).toBe(
            true,
          );
      }
      expect(integrity(dir)).toBe('ok');
    },
    TIMEOUT,
  );

  it(
    'keeps every acknowledged roster row',
    async () => {
      const dir = accountFolder();
      const { acks } = await crash('roster', dir, { killAfterAcks: 25 });
      const store = await testStore(dir);
      for (const i of acks) expect(await store.roster.get(`chat-${i}`)).toBeDefined();
      expect(integrity(dir)).toBe('ok');
    },
    TIMEOUT,
  );

  it(
    'leaves the database whole and the old store in charge when killed before the cutover is written',
    async () => {
      const dir = oldStore();
      await crash('migrate', dir, { arg: 'pause' });
      expect(integrity(dir)).toBe('ok');
      const store = await testStore(dir);
      expect(await isCutOver(store.db)).toBe(false);
      await settleCutover(store, { accountDir: dir, logger });
      expect(await isCutOver(store.db)).toBe(true);
      expect(await count(store, 'a')).toBe(30);
    },
    TIMEOUT,
  );

  it(
    'runs the cutover to the same end when killed just after it was written',
    async () => {
      const dir = oldStore();
      await crash('migrate', dir, { arg: 'commit' });
      const store = await testStore(dir);
      expect(await isCutOver(store.db)).toBe(true);
      await settleCutover(store, { accountDir: dir, logger });
      expect(await count(store, 'a')).toBe(30);
    },
    TIMEOUT,
  );

  it(
    'seals a database whose log was never checkpointed into one file that holds everything',
    async () => {
      const data = accountFolder();
      const dir = join(data, 'accounts', 'main');
      mkdirSync(join(dir, 'chat-logs'), { recursive: true });
      await crash('unclosed', dir);
      expect(existsSync(join(dir, `${DATABASE_FILE}-wal`))).toBe(true);

      sealDatabases(data);
      expect(existsSync(join(dir, `${DATABASE_FILE}-wal`))).toBe(false);
      const copy = accountFolder();
      copyFileSync(join(dir, DATABASE_FILE), join(copy, DATABASE_FILE));
      const store = await testStore(copy);
      expect((await store.records.page('c', { limit: 100 })).entries).toHaveLength(50);
    },
    TIMEOUT,
  );
});

function oldStore(): string {
  const dir = accountFolder();
  const lines = Array.from({ length: 30 }, (_, i) => JSON.stringify(message('a', i)));
  writeFileSync(join(dir, 'chat-logs', 'a.jsonl'), `${lines.join('\n')}\n`);
  return dir;
}

async function count(
  store: Awaited<ReturnType<typeof testStore>>,
  chatId: string,
): Promise<number> {
  return (JSON.parse(await store.db.read(IMPORT_VERIFY.summary, { chatId })) as { count: number })
    .count;
}
