// Every durability step survives a kill -9: what was acknowledged is there after the restart, nothing is
// half done, and the database passes its own integrity check.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATABASE_FILE } from '../../src/store.js';
import { sealDatabases } from '../../src/server-move/seal.js';
import { accountFolder, testStore } from '../helpers/store.js';
import { crash } from './crash.js';
import { DatabaseSync } from '../../src/db/sqlite.js';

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
