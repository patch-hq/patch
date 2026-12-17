import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECORD_WRITE } from '../../src/record-apply.js';
import { toRow } from '../../src/record-rows.js';
import { exportJsonl } from '../../src/migration/export.js';
import { chatFile, event, hooks, logDir, messages, migration, openAccountDb } from './fixture.js';

const blobDir = () => join(logDir(), 'blobs');

describe('the rollback export', () => {
  it('writes what happened after the cutover into files the old store loads', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 3), { parent: 'p' });
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    const after = [
      toRow(event('a', 3) as never, 'a')!,
      toRow(event('a', 1, { content: 'rewritten' }) as never, 'a')!,
      toRow(event('fresh', 0) as never, 'fresh')!,
      toRow({ turn: { type: 'chat.turn_started', chatId: 'a', turnId: 't', seq: 3, at: 5 } }, 'a')!,
    ];
    await db.write(RECORD_WRITE.apply, { rows: after, blobDir: blobDir() });

    const first = await exportJsonl(db, logDir());
    expect(first).toMatchObject({ chats: 2, changed: 2, events: 3 });

    const lines = (chatId: string) =>
      readFileSync(join(logDir(), `${chatId}.jsonl`), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { seq?: number; content?: string; parent?: string });
    const bySeq = new Map(lines('a').flatMap((l) => (l.seq === undefined ? [] : [[l.seq, l]])));
    expect([...bySeq.keys()].sort()).toEqual([0, 1, 2, 3]);
    expect(bySeq.get(1)?.content).toBe('rewritten');
    expect(lines('a').some((l) => l.parent === 'p')).toBe(true);
    expect(lines('fresh')).toHaveLength(1);
    expect(readFileSync(join(logDir(), 'fresh.jsonl'), 'utf8')).toContain('message 0 of fresh');
  });

  it('writes nothing for a chat the old files already hold', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 3), { parent: 'p' }, { reach: 4 });
    const before = readFileSync(join(logDir(), 'a.jsonl'), 'utf8');
    await migration(db, hooks()).run();
    expect(await exportJsonl(db, logDir())).toEqual({
      chats: 1,
      changed: 0,
      events: 0,
      sideRecords: 0,
    });
    expect(readFileSync(join(logDir(), 'a.jsonl'), 'utf8')).toBe(before);
  });

  it('writes a change once: a second export finds the files already match', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 3), { parent: 'p' });
    chatFile('b', ...messages('b', 2));
    await migration(db, hooks()).run();
    await db.write(RECORD_WRITE.apply, {
      rows: [toRow(event('a', 3) as never, 'a')!],
      blobDir: blobDir(),
    });
    const untouched = readFileSync(join(logDir(), 'b.jsonl'), 'utf8');
    expect(await exportJsonl(db, logDir())).toMatchObject({ chats: 2, changed: 1, events: 1 });
    const written = readFileSync(join(logDir(), 'a.jsonl'), 'utf8');
    expect(await exportJsonl(db, logDir())).toEqual({
      chats: 2,
      changed: 0,
      events: 0,
      sideRecords: 0,
    });
    expect(readFileSync(join(logDir(), 'a.jsonl'), 'utf8')).toBe(written);
    expect(readFileSync(join(logDir(), 'b.jsonl'), 'utf8')).toBe(untouched);
  });
});
