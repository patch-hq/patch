// Search behaviour, ported from today's index and search tests (chat-search-index, chat-search, chat-search-routes).
import { describe, expect, it } from 'vitest';
import { compareChatSearchHits, type ChatSearchHit } from '@patch/wire';
import { Database } from '../../src/db/database.js';
import { InvalidCursor, Search } from '../../src/search.js';
import { FIXTURE_MODULE, fixture } from './fixture.js';
import { migratedDb, useTempDir } from './helpers.js';
import { chat, ids, message, searcher } from './search-helpers.js';

const dir = useTempDir();

function world() {
  const db = migratedDb(dir.file());
  chat(db, 'c-local', 'Deploy pipeline', 300);
  chat(db, 'c-remote', 'Garden', 200);
  chat(db, 'c-nolog', 'Old deploy notes', 100);
  message(db, 'c-remote', 1, 'user', 'can you check the DEPLOY of the greenhouse sensors?');
  message(db, 'c-remote', 2, 'assistant', 'nothing relevant here');
  message(db, 'c-local', 1, 'user', 'hello');
  return { db, search: searcher(db) };
}

describe('search', () => {
  it('finds by name and by message text, name matches first', async () => {
    const { search } = world();
    const page = await search.search('deploy', { limit: 10 });
    expect(ids(page)).toEqual(['c-local', 'c-nolog', 'c-remote']);
    expect(page.hits.map((h) => h.nameMatch)).toEqual([true, true, false]);
    expect(page.hits[2]).toMatchObject({
      messageMatches: 1,
      snippet: { seq: 1, role: 'user', createdAt: 5001 },
    });
    expect(page.hits[2]!.snippet!.text).toContain('DEPLOY');
    expect(page.hits[0]!.snippet).toBeNull();
    expect(page.capped).toBe(false);
  });

  it('ranks a name match above a newer message match', async () => {
    const { db, search } = world();
    chat(db, 'c-new', 'Unrelated', 900);
    message(db, 'c-new', 1, 'user', 'the greenhouse again');
    expect(ids(await search.search('greenhouse', { limit: 10 }))).toEqual(['c-new', 'c-remote']);
    chat(db, 'c-named', 'Greenhouse plans', 1);
    expect(ids(await search.search('greenhouse', { limit: 10 }))[0]).toBe('c-named');
  });

  it('orders as compareChatSearchHits does, ties broken by chat id', async () => {
    const { db, search } = world();
    for (const id of ['t-b', 't-a', 't-c']) chat(db, id, 'tie', 50);
    const page = await search.search('tie', { limit: 10 });
    const sorted = [...page.hits].sort((a, b) =>
      compareChatSearchHits(a as unknown as ChatSearchHit, b as unknown as ChatSearchHit),
    );
    expect(ids(page)).toEqual(['t-a', 't-b', 't-c']);
    expect(page.hits).toEqual(sorted);
  });

  it('matches a fragment inside a word, case-insensitively, and a pasted chat id', async () => {
    const { search } = world();
    expect(ids(await search.search('ENSOR', { limit: 10 }))).toEqual(['c-remote']);
    const byId = await search.search('c-local', { limit: 10 });
    expect(byId.hits[0]).toMatchObject({ chatId: 'c-local', nameMatch: true });
    expect(ids(await search.search('ocal', { limit: 10 }))).toEqual(['c-local']);
  });

  it('requires every term, and treats a quoted run as one phrase across a line break', async () => {
    const { db, search } = world();
    message(db, 'c-local', 2, 'user', 'Replace the BOILER\nvalve   today');
    expect(ids(await search.search('boiler valve', { limit: 10 }))).toEqual(['c-local']);
    expect(ids(await search.search('"boiler valve"', { limit: 10 }))).toEqual(['c-local']);
    expect(ids(await search.search('"valve boiler"', { limit: 10 }))).toEqual([]);
    expect(ids(await search.search('boiler tomorrow', { limit: 10 }))).toEqual([]);
  });

  it('matches names only when a term is under three characters', async () => {
    const { db, search } = world();
    message(db, 'c-local', 3, 'user', 'an ox in the garden');
    const page = await search.search('ga', { limit: 10 });
    expect(page.hits.map((h) => [h.chatId, h.messageMatches])).toEqual([['c-remote', 0]]);
    expect(ids(await search.search('garden ox', { limit: 10 }))).toEqual([]);
    expect(ids(await search.search('garden ar', { limit: 10 }))).toEqual(['c-remote']);
  });

  it('indexes user and assistant text only, and never an empty message', async () => {
    const { db, search } = world();
    message(db, 'c-local', 5, 'system', 'zebra system');
    message(db, 'c-local', 6, 'user', ['zebra', 'blocks']);
    message(db, 'c-local', 7, 'user', ' \n\t ');
    expect(ids(await search.search('zebra', { limit: 10 }))).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM msg_key WHERE chat_id = 'c-local'").get()).toEqual(
      { n: 1 },
    );
  });

  it('counts a chat’s matching messages and cuts the snippet from the newest', async () => {
    const { db, search } = world();
    message(db, 'c-remote', 3, 'assistant', 'second sensors report');
    const [hit] = (await search.search('sensors', { limit: 10 })).hits;
    expect(hit).toMatchObject({
      chatId: 'c-remote',
      messageMatches: 2,
      snippet: { seq: 3, role: 'assistant' },
    });
  });

  it('keeps to the chats asked for', async () => {
    const { search } = world();
    expect(
      ids(await search.search('deploy', { limit: 10, chatIds: ['c-remote', 'c-nolog'] })),
    ).toEqual(['c-nolog', 'c-remote']);
    expect(ids(await search.search('ga', { limit: 10, chatIds: ['c-local'] }))).toEqual([]);
    expect(ids(await search.search('deploy', { limit: 10, chatIds: [] }))).toEqual([]);
  });

  it('pages without overlap or gap, and the last page has no cursor', async () => {
    const { search } = world();
    const first = await search.search('deploy', { limit: 2 });
    expect(ids(first)).toEqual(['c-local', 'c-nolog']);
    const second = await search.search('deploy', { limit: 2, cursor: first.nextCursor! });
    expect(ids(second)).toEqual(['c-remote']);
    expect(second.nextCursor).toBeNull();
  });

  it('rejects a cursor it did not issue and a limit out of range', async () => {
    const { search } = world();
    await expect(search.search('deploy', { limit: 5, cursor: 'nope' })).rejects.toBeInstanceOf(
      InvalidCursor,
    );
    await expect(search.search('deploy', { limit: 0 })).rejects.toThrow('limit');
    await expect(search.search('deploy', { limit: 201 })).rejects.toThrow('limit');
  });

  it('finds nothing for an empty query, and no chat the roster does not know', async () => {
    const { db, search } = world();
    message(db, 'orphan', 1, 'user', 'deploy orphan');
    expect(ids(await search.search('""', { limit: 10 }))).toEqual([]);
    expect(ids(await search.search('orphan', { limit: 10 }))).toEqual([]);
  });
});

describe('search on a reader thread', () => {
  it('answers from a reader’s snapshot of what the writer committed', async () => {
    const db = await Database.open({
      path: dir.file(),
      modules: [FIXTURE_MODULE, new URL('../../src/db/search-ops.ts', import.meta.url).href],
      onFatal: (error) => {
        throw error;
      },
    });
    try {
      await db.write(fixture.upsertChat, {
        chatId: 'c',
        row: { name: 'Boiler', lastUpdated: 1 },
      });
      await db.write(fixture.append, [
        {
          chatId: 'c',
          seq: 0,
          body: { type: 'chat.message', role: 'user', content: 'the pump failed' },
        },
      ]);
      const page = await new Search(db).search('pump', { limit: 5 });
      expect(page.hits[0]).toMatchObject({ chatId: 'c', messageMatches: 1, nameMatch: false });
    } finally {
      await db.close();
    }
  });
});
