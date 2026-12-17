import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChatLogStore } from '../../src/chat-log-store.js';
import { RECORD_WRITE } from '../../src/record-apply.js';
import { toRow } from '../../src/record-rows.js';
import { exportJsonl } from '../../src/migration/export.js';
import {
  account,
  chatFile,
  event,
  hooks,
  logDir,
  messages,
  migration,
  openAccountDb,
} from './fixture.js';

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
    expect(first).toMatchObject({ chats: 2, events: 3 });

    const old = new ChatLogStore({ dataDir: account(), logger: { warn: () => undefined } });
    const events = old.read('a', -1) as Array<{ seq: number; content?: string }>;
    expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3]);
    expect(events.find((e) => e.seq === 1)?.content).toBe('rewritten');
    expect(old.parentOf('a')).toBe('p');
    expect(old.read('fresh', -1)).toHaveLength(1);
    expect(readFileSync(join(logDir(), 'fresh.jsonl'), 'utf8')).toContain('message 0 of fresh');
  });

  it('writes nothing for a chat the old files already hold', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 3));
    await migration(db, hooks()).run();
    expect(await exportJsonl(db, logDir())).toMatchObject({ chats: 1, events: 0 });
  });
});
