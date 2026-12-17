import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openWriter } from '../../src/db/sqlite.js';
import { Roster } from '../../src/roster.js';
import { IMPORT_VERIFY } from '../../src/migration/read-ops.js';
import { isCutOver } from '../../src/migration/migration.js';
import { IMPORT } from '../../src/migration/ops.js';
import {
  account,
  chatFile,
  dbPath,
  event,
  growChat,
  hooks,
  lines,
  logDir,
  logger,
  messages,
  migration,
  openAccountDb,
} from './fixture.js';

const count = async (db: Awaited<ReturnType<typeof openAccountDb>>, chatId: string) =>
  JSON.parse(await db.read(IMPORT_VERIFY.summary, { chatId })) as { count: number; top: number };

describe('the migration', () => {
  it('imports every chat, verifies, and cuts over once', async () => {
    const db = await openAccountDb();
    chatFile(
      'a',
      ...messages('a', 30),
      { parent: 'b' },
      { reach: 40 },
      event('a', 5, { content: 'edited' }),
    );
    chatFile('b', ...messages('b', 5), {
      turn: { type: 'chat.turn_started', chatId: 'b', turnId: 't1', seq: 0, at: 1 },
    });
    const h = hooks();
    const done = await migration(db, h).run();
    expect(done).toMatchObject({ phase: 'done', chatsDone: 2, chatsTotal: 2, problems: [] });
    expect(await count(db, 'a')).toMatchObject({ count: 30, top: 29 });
    expect(await count(db, 'b')).toMatchObject({ count: 5, top: 4 });
    expect(h.pause).toHaveBeenCalledOnce();
    expect(h.commit).toHaveBeenCalledOnce();
    expect(h.abort).not.toHaveBeenCalled();
    expect(await isCutOver(db)).toBe(true);
    expect((await migration(db, hooks()).run()).phase).toBe('done');
  });

  it('logs how long each phase took', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 5));
    const log = logger();
    await migration(db, hooks(), log).run();
    const phases = log.info.mock.calls
      .filter(([, message]) => message === 'migration: phase finished')
      .map(([fields]) => (fields as { phase: string; ms: number }).phase);
    expect(phases).toEqual([
      'import',
      'message index',
      'verify',
      'integrity_check',
      'final catch-up',
      'final roster and verify',
    ]);
  });

  it('indexes messages in one pass, and leaves the index kept up to date for what follows', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 12));
    chatFile('b', ...messages('b', 4), event('b', 2, { content: 'edited later' }));
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    const raw = openWriter(dbPath());
    const count = (sql: string) => Number((raw.prepare(sql).get() as { n: number }).n);
    expect(count('SELECT count(*) AS n FROM msg_key')).toBe(16);
    expect(count("SELECT count(*) AS n FROM msg_fts WHERE msg_fts MATCH 'essage'")).toBe(15);
    expect(count("SELECT count(*) AS n FROM msg_fts WHERE msg_fts MATCH 'edited later'")).toBe(1);
    expect(
      count("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'msg_%'"),
    ).toBe(3);
    raw.exec(
      `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body) VALUES ('a', 99, '', 'chat.message', 1, 1,
        '{"type":"chat.message","role":"user","content":"after the cutover"}')`,
    );
    expect(count("SELECT count(*) AS n FROM msg_fts WHERE msg_fts MATCH 'after the cutover'")).toBe(
      1,
    );
    raw.close();
  });

  it('indexes on resume when a run stopped with the index still deferred', async () => {
    const db = await openAccountDb();
    await db.write(IMPORT.deferIndex, {});
    chatFile('a', ...messages('a', 6));
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    const raw = openWriter(dbPath());
    expect(
      Number((raw.prepare('SELECT count(*) AS n FROM msg_key').get() as { n: number }).n),
    ).toBe(6);
    raw.close();
  });

  it('builds the index a few chats at a time, covering every chat once', async () => {
    const db = await openAccountDb();
    await db.write(IMPORT.deferIndex, {});
    const raw = openWriter(dbPath());
    for (const chat of ['a', 'b', 'c', 'd', 'e']) {
      for (let seq = 0; seq < 3; seq++) {
        raw.exec(
          `INSERT INTO events (chat_id, seq, branch, type, ts, fmt, body) VALUES ('${chat}', ${seq}, '', 'chat.message', 1, 1,
            '{"type":"chat.message","role":"user","content":"hello from ${chat} ${seq}"}')`,
        );
      }
    }
    const count = () =>
      Number((raw.prepare('SELECT count(*) AS n FROM msg_key').get() as { n: number }).n);
    expect(count()).toBe(0);
    const covered: string[] = [];
    for (let after = ''; ; ) {
      const { last } = await db.write(IMPORT.buildIndex, { after, n: 2 });
      if (last === null) break;
      covered.push(last);
      after = last;
    }
    expect(covered).toEqual(['b', 'd', 'e']);
    expect(count()).toBe(15);
    await db.write(IMPORT.clearIndex, {});
    expect(count()).toBe(0);
    raw.close();
  });

  it('commits many small files together rather than one by one', async () => {
    const sizes: number[] = [];
    const db = await openAccountDb((size) => sizes.push(size));
    for (let i = 0; i < 60; i++) chatFile(`c${i}`, ...messages(`c${i}`, 3));
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    // The import's commits are the ones with several files in them; verification writes one file at a time.
    const shared = sizes.filter((n) => n > 1);
    expect(shared.reduce((a, n) => a + n, 0)).toBeGreaterThanOrEqual(55);
    expect(shared.length).toBeLessThanOrEqual(3);
  });

  it('picks up bytes written while it ran, under the pause', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 10));
    const h = hooks({ pause: async () => growChat('a', ...messages('a', 5, 10)) });
    expect((await migration(db, h).run()).phase).toBe('done');
    expect(await count(db, 'a')).toMatchObject({ count: 15, top: 14 });
  });

  it('resumes from the offsets it recorded, without importing a line twice', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 10));
    const stop = hooks({ pause: async () => Promise.reject(new Error('killed')) });
    await expect(migration(db, stop).run()).rejects.toThrow('killed');
    growChat('a', ...messages('a', 3, 10));
    const log = logger();
    expect((await migration(db, hooks(), log).run()).phase).toBe('done');
    expect(await count(db, 'a')).toMatchObject({ count: 13, top: 12 });
    expect(log.error).not.toHaveBeenCalled();
  });

  it('leaves a line still being written until it is whole', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 4));
    appendFileSync(join(logDir(), 'a.jsonl'), '{"type":"chat.mess');
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    expect(await count(db, 'a')).toMatchObject({ count: 4 });
  });

  it('counts a line that is not JSON and says so, as the old store skipped it silently', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 2), 'not json', ...messages('a', 2, 2));
    const log = logger();
    expect((await migration(db, hooks(), log).run()).phase).toBe('done');
    expect(await count(db, 'a')).toMatchObject({ count: 4 });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ file: 'a.jsonl', lines: 1 }),
      expect.any(String),
    );
  });

  it('leaves the old store serving when a file holds another chat’s line', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 2), event('other', 9));
    chatFile('b', ...messages('b', 2));
    const h = hooks();
    const done = await migration(db, h, logger()).run();
    expect(done.phase).toBe('failed');
    expect(done.problems.join()).toContain('a.jsonl');
    expect(h.pause).not.toHaveBeenCalled();
    expect(await isCutOver(db)).toBe(false);
  });

  it('lets the latest line for a seq win, as the old store does, and says so', async () => {
    const db = await openAccountDb();
    chatFile(
      'a',
      event('a', 0),
      event('a', 1),
      event('a', 0, { role: 'assistant', content: 'later' }),
    );
    const log = logger();
    expect((await migration(db, hooks(), log).run()).phase).toBe('done');
    expect(await count(db, 'a')).toMatchObject({ count: 2, top: 1 });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ file: 'a.jsonl', events: 1 }),
      expect.any(String),
    );
  });

  it('fails verification, and resumes the old store, when the database lost an event', async () => {
    const db = await openAccountDb();
    chatFile('a', ...messages('a', 10));
    const lose = hooks({
      pause: async () => {
        const raw = openWriter(dbPath());
        raw.exec("DELETE FROM events WHERE chat_id = 'a' AND seq = 3");
        raw.exec('UPDATE import_files SET verified_offset = 0');
        raw.close();
      },
    });
    const done = await migration(db, lose, logger()).run();
    expect(done.phase).toBe('failed');
    expect(done.problems[0]).toContain('9 up to');
    expect(lose.abort).toHaveBeenCalledOnce();
    expect(lose.commit).not.toHaveBeenCalled();
    expect(await isCutOver(db)).toBe(false);
  });

  it('replaces the roster with what the chat index leaves', async () => {
    const db = await openAccountDb();
    const row = (chatId: string) => ({
      chatId,
      name: chatId,
      folder: '/p/a',
      hostId: 'h',
      status: 'active',
    });
    writeFileSync(
      join(account(), 'chat-index.jsonl'),
      lines(
        { c: row('a') },
        { c: row('b') },
        { f: ['a', { host: 'x' }] },
        { x: 'b' },
        { c: { ...row('a'), name: 'renamed' } },
      ),
    );
    chatFile('a', ...messages('a', 1));
    await new Roster(db).upsert(row('stale') as never);
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    const roster = new Roster(db);
    expect((await roster.get('a'))?.name).toBe('renamed');
    expect(await roster.get('b')).toBeUndefined();
    expect(await roster.get('stale')).toBeUndefined();
  });

  it('reports a chat index line it cannot place, and keeps the old store', async () => {
    const db = await openAccountDb();
    writeFileSync(join(account(), 'chat-index.jsonl'), lines({ z: 1 }));
    const h = hooks();
    const done = await migration(db, h, logger()).run();
    expect(done.phase).toBe('failed');
    expect(h.abort).toHaveBeenCalledOnce();
  });

  it('migrates nothing when there is no old store', async () => {
    const db = await openAccountDb();
    expect((await migration(db, hooks()).run()).phase).toBe('done');
  });

  it('imports a chat longer than one chunk, with every event', async () => {
    const db = await openAccountDb();
    const big = messages('big', 6000).map((e) => ({
      ...e,
      content: `${e.content} ${'y'.repeat(1000)}`,
    }));
    chatFile('big', ...big);
    expect((await migration(db, hooks()).run()).phase).toBe('done');
    expect(await count(db, 'big')).toMatchObject({ count: 6000, top: 5999 });
  });
});
