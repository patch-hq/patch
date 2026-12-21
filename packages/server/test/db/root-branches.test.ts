import { describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { SCHEMA } from '../../src/db/schema.js';
import { openWriter } from '../../src/db/sqlite.js';
import { useTempDir } from './helpers.js';

const dir = useTempDir();

describe('the migration that gives every chat its main branch', () => {
  it('fills a row and a question that name none, and leaves the ones that do', () => {
    const db = openWriter(dir.file());
    SCHEMA.baseline(db);
    db.exec(`
      CREATE TABLE import_files (file TEXT PRIMARY KEY);
      CREATE TABLE import_state (name TEXT PRIMARY KEY);
      CREATE TABLE export_baseline (chat_id TEXT PRIMARY KEY);
      PRAGMA user_version = 3;
    `);
    const chat = db.prepare('INSERT INTO chats (chat_id, row_json) VALUES (?, ?)');
    chat.run('bare', JSON.stringify({ activeBranchId: null, branches: [], createdAt: 5 }));
    chat.run(
      'forked',
      JSON.stringify({ activeBranchId: 'forked-b1', branches: [{ branchId: 'forked-b1' }] }),
    );
    const event = db.prepare(
      "INSERT INTO events (chat_id, seq, branch, type, fmt, body) VALUES (?, ?, ?, 'chat.message', 0, '{}')",
    );
    event.run('bare', 0, 'bare-b0');
    event.run('bare', 4, '');
    const side = db.prepare("INSERT INTO side (chat_id, kind, key, json) VALUES (?, 'q', ?, ?)");
    side.run('bare', 'after-entry', JSON.stringify({ request: { seq: 2 } }));
    side.run('bare', 'after-unbranched', JSON.stringify({ request: { seq: 9 } }));
    side.run('bare', 'named', JSON.stringify({ request: { seq: 2 }, branchId: 'bare-b7' }));

    migrate(db, SCHEMA);
    migrate(db, SCHEMA);

    const row = (id: string) =>
      JSON.parse(
        (db.prepare('SELECT row_json FROM chats WHERE chat_id = ?').get(id) as { row_json: string })
          .row_json,
      );
    expect(row('bare')).toMatchObject({
      activeBranchId: 'bare-b0',
      branches: [
        {
          branchId: 'bare-b0',
          parentBranchId: null,
          forkFromSeq: null,
          label: 'main',
          createdAt: 5,
        },
      ],
    });
    expect(row('forked').activeBranchId).toBe('forked-b1');
    const asked = (key: string) =>
      JSON.parse(
        (
          db.prepare("SELECT json FROM side WHERE kind = 'q' AND key = ?").get(key) as {
            json: string;
          }
        ).json,
      ).branchId;
    expect(asked('after-entry')).toBe('bare-b0');
    expect(asked('after-unbranched')).toBe('bare-b0');
    expect(asked('named')).toBe('bare-b7');
  });
});
