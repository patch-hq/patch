// Account-wide chat listing and search through the server (spec/06 § Cross-chat toolset — `patch_list_chats`,
// `patch_search_chats`).
import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { searchChats } from '../src/chat-search.js';
import { bridge } from './helpers/bridge-rig.js';
import { queryRig } from './helpers/query-rig.js';
import { chatRow } from './helpers/roster-rows.js';

const rig = () =>
  queryRig(
    [
      chatRow('c-local', { hostId: 'host-a', name: 'Deploy pipeline', lastUpdated: 300 }),
      chatRow('c-remote', {
        hostId: 'host-b',
        name: 'Garden',
        folder: '/home/garden',
        lastUpdated: 200,
      }),
      chatRow('c-nolog', { hostId: 'host-b', name: 'Old deploy notes', lastUpdated: 100 }),
    ],
    [
      { chatId: 'c-remote', content: 'can you check the DEPLOY of the greenhouse sensors?' },
      { chatId: 'c-remote', role: 'assistant', content: 'nothing relevant here' },
      { chatId: 'c-local', content: 'hello' },
    ],
  );

describe('searchChats', () => {
  it('finds by name and message text across hosts, name matches first', async () => {
    const r = await searchChats(await rig(), 'deploy');
    expect(r.results.map((x) => x.chatId)).toEqual(['c-local', 'c-nolog', 'c-remote']);
    expect(r.results[0]!.matchedIn).toEqual(['name']);
    expect(r.results[2]).toMatchObject({
      hostId: 'host-b',
      matchedIn: ['messages'],
      excerpts: [{ seq: 1, role: 'user' }],
    });
    expect(r.results[2]!.excerpts[0]!.text).toContain('DEPLOY');
    // An excerpt carries when it was said, for the host to tell in words.
    expect((r.results[2]!.excerpts[0] as { ts?: number }).ts).toBe(5_000);
  });

  it('matches a fragment inside a word, and a pasted chat id', async () => {
    const d = await rig();
    expect((await searchChats(d, 'ensor')).results.map((x) => x.chatId)).toEqual(['c-remote']);
    expect((await searchChats(d, 'c-local')).results[0]).toMatchObject({
      chatId: 'c-local',
      matchedIn: ['name'],
    });
  });

  it('matches names only under three characters', async () => {
    const r = await searchChats(await rig(), 'ga');
    expect(r.results.map((x) => x.chatId)).toEqual(['c-remote']);
    expect(r.results[0]!.matchedIn).toEqual(['name']);
  });

  it('answers a miss with no results, and no index still catching up', async () => {
    expect(await searchChats(await rig(), 'zzz')).toEqual({
      results: [],
      truncated: false,
      chatsWithoutLog: 0,
    });
  });

  it('truncates to the limit and reports it', async () => {
    const r = await searchChats(await rig(), 'deploy', 1);
    expect(r.results).toHaveLength(1);
    expect(r.truncated).toBe(true);
  });
});

describe('cross-host bridge: listing and search', () => {
  it('list_chats names every chat with its name, folder and status, whatever its host', async () => {
    const res = (await bridge(await rig()).ask({ type: 'patch.list_chats.request' })) as Extract<
      WireEvent,
      { type: 'patch.list_chats.response' }
    >;
    expect(res.chats.find((c) => c.chatId === 'c-remote')).toMatchObject({
      hostId: 'host-b',
      name: 'Garden',
      folder: '/home/garden',
      status: 'active',
    });
  });

  it('answers a search request to the asking host', async () => {
    const b = bridge(await rig());
    const event = await b.ask({ type: 'patch.search_chats.request', query: 'greenhouse' });
    expect(b.sent[0]!.hostId).toBe('host-a');
    expect(event).toMatchObject({
      type: 'patch.search_chats.response',
      sourceChatId: 'cli',
      query: 'greenhouse',
      results: [{ chatId: 'c-remote', hostId: 'host-b' }],
    });
  });
});

describe('a list its host can wait for a person about', () => {
  it('is every chat or a card, never the lineage alone', async () => {
    const d = await rig();
    const ask = (event: object, mode: 'ask' | 'off' | 'always' = 'ask') =>
      bridge(d, mode).ask({ sourceChatId: 'c-local', requestId: 'r1', ...event });
    for (const [event, nothing] of [
      [{ type: 'patch.list_chats.request' }, { chatCount: 0, chats: [] }],
      [{ type: 'patch.search_chats.request', query: 'deploy' }, { results: [] }],
      [{ type: 'patch.activity.request', since: 0, until: 9_000 }, { messages: [] }],
    ] as const) {
      const may = { ...event, mayAsk: true };
      expect(await ask(may)).toMatchObject({
        requestId: 'r1',
        ...nothing,
        sensitive: { error: 'approval_required', card: { title: 'See all your chats' } },
      });
      expect(await ask(may, 'off')).toMatchObject({
        ...nothing,
        sensitive: { error: 'sensitive_off' },
      });
      expect(await ask(may, 'always')).not.toHaveProperty('sensitive');
    }
    const list = { type: 'patch.list_chats.request' };
    expect(await ask({ ...list, mayAsk: true }, 'always')).toMatchObject({ chatCount: 3 });
    // One that asks nobody (an older host, a lookup by name) is answered as before.
    expect(await ask(list)).toMatchObject({ requestId: 'r1', chats: [{ chatId: 'c-local' }] });
  });
});

describe('list_chats paging', () => {
  const many = (n: number) =>
    queryRig(
      Array.from({ length: n }, (_, i) =>
        chatRow(`c${String(i).padStart(3, '0')}`, { lastUpdated: 100 + i }),
      ),
    );

  it('gives a request with no limit one page, and no next', async () => {
    const res = (await bridge(await many(205)).ask({
      type: 'patch.list_chats.request',
    })) as Extract<WireEvent, { type: 'patch.list_chats.response' }>;
    expect(res.chats).toHaveLength(200);
    expect(res.chatCount).toBe(200);
    expect(res.next).toBeUndefined();
  });

  it('pages a request that gives a limit, to the end', async () => {
    const d = await many(5);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const res = (await bridge(d).ask({
        type: 'patch.list_chats.request',
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      })) as Extract<WireEvent, { type: 'patch.list_chats.response' }>;
      seen.push(...res.chats.map((c) => c.chatId));
      cursor = res.next;
    } while (cursor);
    expect(seen).toEqual(['c004', 'c003', 'c002', 'c001', 'c000']);
  });
});
