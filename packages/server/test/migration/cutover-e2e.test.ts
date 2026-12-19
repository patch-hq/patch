// The first boot after an upgrade: a server started on a folder that only has the old jsonl store serves
// from the database, with every chat, every event and the search, and the next boot has nothing to do.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { chatApp } from '../helpers/chat-app.js';
import { event, lines } from './fixture.js';

let app: Awaited<ReturnType<typeof chatApp>>;
afterEach(async () => app.close());

const chat = (chatId: string, name: string) => ({
  chatId,
  name,
  folder: '/p/a',
  hostId: 'h',
  status: 'active',
  lastUpdated: 1,
});

function plantOldStore(accountDir: string): void {
  const logs = join(accountDir, 'chat-logs');
  mkdirSync(logs, { recursive: true });
  const a = Array.from({ length: 40 }, (_, i) => event('a', i, { content: `needle ${i}` }));
  const b = Array.from({ length: 3 }, (_, i) => event('b', i));
  writeFileSync(join(logs, 'a.jsonl'), lines(...a));
  writeFileSync(join(logs, 'b.jsonl'), lines(...b));
  writeFileSync(
    join(accountDir, 'chat-index.jsonl'),
    lines({ c: chat('a', 'Alpha') }, { c: chat('b', 'Beta') }),
  );
}

describe('first boot on an old store', () => {
  it('serves every chat and every event from the database', async () => {
    app = await chatApp(plantOldStore);

    const list = await app.get('/api/chats');
    expect(list.statusCode).toBe(200);
    const names = (list.json().chats as Array<{ name: string }>).map((c) => c.name).sort();
    expect(names).toEqual(['Alpha', 'Beta']);

    expect((await app.store.records.page('a', { limit: 100 })).entries).toHaveLength(40);
    expect((await app.store.records.page('b', { limit: 100 })).entries).toHaveLength(3);

    const hit = await app.store.search.search('needle', { limit: 10 });
    expect(hit.hits.map((h) => h.chatId)).toEqual(['a']);
  });
});
