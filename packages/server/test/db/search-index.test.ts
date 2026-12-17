// What the database's triggers index, bounds on every query, and the plan check over search's statements.
import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { MESSAGE_CAP, SHORT_SCAN_CHATS } from '../../src/db/search-ops.js';
import { MAX_INDEXED_CHARS } from '../../src/db/search-text.js';
import { messageOf } from '../../src/record-message.js';
import { allPlanProblems, planProblems } from './plan-check.js';
import { migratedDb, useTempDir } from './helpers.js';
import { chat, ids, message, searcher } from './search-helpers.js';

const dir = useTempDir();
const indexed = (db: ReturnType<typeof migratedDb>, chatId = 'c') =>
  db
    .prepare(
      `SELECT k.seq AS seq, k.role AS role, k.ts AS ts FROM msg_key k WHERE k.chat_id = ? ORDER BY k.seq`,
    )
    .all(chatId);
const matching = (db: ReturnType<typeof migratedDb>, term: string) =>
  db.prepare('SELECT rowid FROM msg_fts WHERE msg_fts MATCH ?').all(`"${term}"`).length;

describe('message triggers', () => {
  it('index the text today’s index would: collapsed, trimmed, capped at 20,000 characters', () => {
    const db = migratedDb(dir.file());
    chat(db, 'c', 'x');
    const samples = [
      'plain text',
      'a\u00a0b\u2028c\u000bd\u000ce  f\r\n\tg',
      `${' '.repeat(100)}wide${' '.repeat(100)}gap`,
      `${'a'.repeat(MAX_INDEXED_CHARS - 1)} 😀zebra`,
      `${'ab '.repeat(MAX_INDEXED_CHARS)}end`,
      '   ',
      '',
    ];
    samples.forEach((content, seq) => message(db, 'c', seq, 'user', content));
    const old = samples.map((content, seq) =>
      messageOf({ type: 'chat.message', seq, role: 'user', content } as WireEvent),
    );
    expect(indexed(db).map((r) => r.seq)).toEqual(old.flatMap((m) => (m ? [m.seq] : [])));
    expect(matching(db, 'wide gap')).toBe(1);
    expect(matching(db, 'b c d e f g')).toBe(1);
    expect(matching(db, 'zebra')).toBe(0);
    expect(matching(db, 'end')).toBe(0);
  });

  it('record the role and time, and index users’ messages by role and time', () => {
    const db = migratedDb(dir.file());
    chat(db, 'c', 'x');
    message(db, 'c', 0, 'user', 'one', 10);
    message(db, 'c', 1, 'assistant', 'two', null);
    expect(indexed(db)).toEqual([
      { seq: 0, role: 'user', ts: 10 },
      { seq: 1, role: 'assistant', ts: null },
    ]);
    const plan = db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT chat_id, seq FROM msg_key WHERE role = 'user' AND ts >= 5 AND ts < 20",
      )
      .all();
    expect(plan.map((p) => p.detail).join()).toContain('msg_key_by_role_ts');
  });

  it('follow a body change: the old text goes, the new text is found', () => {
    const db = migratedDb(dir.file());
    chat(db, 'c', 'x');
    message(db, 'c', 0, 'user', 'first draft');
    const body = (content: unknown, role = 'user') =>
      JSON.stringify({ type: 'chat.message', role, content });
    const edit = (value: string) =>
      db.prepare("UPDATE events SET body = ? WHERE chat_id = 'c' AND seq = 0").run(value);
    edit(body('second draft'));
    expect(matching(db, 'first')).toBe(0);
    expect(matching(db, 'second')).toBe(1);
    edit(body('   '));
    expect(indexed(db)).toEqual([]);
    expect(matching(db, 'second')).toBe(0);
    edit(body('third', 'assistant'));
    expect(indexed(db)).toEqual([{ seq: 0, role: 'assistant', ts: 5000 }]);
    edit(body('system', 'system'));
    expect(indexed(db)).toEqual([]);
    db.prepare(
      "UPDATE events SET body = ?, type = 'chat.input' WHERE chat_id = 'c' AND seq = 0",
    ).run(body('fourth'));
    expect(matching(db, 'fourth')).toBe(0);
  });

  it('follow a time change and a delete', () => {
    const db = migratedDb(dir.file());
    chat(db, 'c', 'x');
    message(db, 'c', 0, 'user', 'kept words', 1);
    db.prepare("UPDATE events SET ts = 99 WHERE chat_id = 'c'").run();
    expect(indexed(db)).toEqual([{ seq: 0, role: 'user', ts: 99 }]);
    db.prepare("DELETE FROM events WHERE chat_id = 'c'").run();
    expect(indexed(db)).toEqual([]);
    expect(matching(db, 'kept')).toBe(0);
  });

  it('keep chats_fts holding the id and name, but a name match ignores preview and summary', async () => {
    const db = migratedDb(dir.file());
    db.prepare('INSERT INTO chats (chat_id, row_json) VALUES (?, ?)').run(
      'abc-123',
      JSON.stringify({
        name: 'Budget',
        preview: 'zebra preview',
        statusSummary: 'giraffe',
        lastUpdated: 1,
      }),
    );
    const search = searcher(db);
    expect(ids(await search.search('budget', { limit: 5 }))).toEqual(['abc-123']);
    expect(ids(await search.search('zebra', { limit: 5 }))).toEqual([]);
    expect(ids(await search.search('giraffe', { limit: 5 }))).toEqual([]);
    expect(ids(await search.search('c-12', { limit: 5 }))).toEqual(['abc-123']);
  });
});

describe('bounds', () => {
  it('count only the newest MESSAGE_CAP matching messages, and say so', async () => {
    const db = migratedDb(dir.file());
    chat(db, 'c', 'x');
    db.exec('BEGIN');
    for (let seq = 0; seq < MESSAGE_CAP + 10; seq++) message(db, 'c', seq, 'user', 'common word');
    db.exec('COMMIT');
    const page = await searcher(db).search('common', { limit: 5 });
    expect(page.hits[0]).toMatchObject({
      messageMatches: MESSAGE_CAP,
      snippet: { seq: MESSAGE_CAP + 9 },
    });
    expect(page.capped).toBe(true);
    expect((await searcher(db).search('rareword', { limit: 5 })).capped).toBe(false);
  });

  it('look at the newest SHORT_SCAN_CHATS chats when every term is too short', async () => {
    const db = migratedDb(dir.file());
    db.exec('BEGIN');
    for (let i = 0; i < SHORT_SCAN_CHATS + 5; i++)
      chat(db, `c${i}`, i === 0 ? 'zz oldest' : 'zz', i);
    db.exec('COMMIT');
    const page = await searcher(db).search('zz', { limit: 200 });
    expect(page.capped).toBe(true);
    expect(page.hits.map((h) => h.chatId)).not.toContain('c0');
    const scoped = await searcher(db).search('zz', { limit: 5, chatIds: ['c0'] });
    expect(ids(scoped)).toEqual(['c0']);
    expect(scoped.capped).toBe(false);
  });
});

describe('query plans', () => {
  it('read no whole table in any search statement', () => {
    const db = migratedDb(dir.file());
    expect(allPlanProblems(db, 'search.')).toEqual([]);
  });

  it('use the full-text index and a bounded, ordered walk for message matches', () => {
    const db = migratedDb(dir.file());
    const sql = `SELECT k.chat_id FROM msg_fts f JOIN msg_key k ON k.rowid = f.rowid
      WHERE msg_fts MATCH 'x' ORDER BY f.rowid DESC LIMIT 5`;
    expect(planProblems(db, 'm', sql)).toEqual([]);
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((p) => String(p.detail));
    expect(plan.some((d) => d.includes('TEMP B-TREE'))).toBe(false);
  });
});
