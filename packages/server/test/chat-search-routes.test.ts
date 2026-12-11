// Chat search REST (spec/03 § Chat search).
//
// The server searches every chat itself — names and the message text in its
// search index — whichever host the chat is on and whether or not that host is
// online. No host is ever asked. Results are ranked under the one shared
// ordering and paged; `exclude` leaves groups out and `counts` says how many
// each holds.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { ChatSearchResponse, type WireEvent } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { searchStore } from './helpers/search-store.js';

describe('chat search route', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-chat-search-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Three registered hosts: d1 (home) and mac online, pi offline. */
  async function boot(link = new InProcessHostLink()) {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(44));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    for (const id of ['d1', 'mac', 'pi']) {
      registry.setDaemonKey({ hostId: id, publicKey: user.publicKey, issuedAt: 1 });
    }
    registry.setHostName('mac', 'MacBook');
    link.addOnlineHost('mac');
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'web',
    });
    const built = await buildAll({ logger: false, registry, hostLink: link });
    const auth = { authorization: `Bearer ${jwt}` };
    const get = async (qs: string) =>
      built.app.inject({ method: 'GET', url: `/api/chats/search?${qs}`, headers: auth });
    const body = async (qs: string) => ChatSearchResponse.parse((await get(qs)).json());
    /** A chat on `hostId`, with its index entry and what it said. */
    const chat = (
      chatId: string,
      hostId: string,
      opts: {
        name?: string;
        lastUpdated?: number;
        messages?: Array<{ role: 'user' | 'assistant'; content: string; createdAt?: number }>;
        state?: Record<string, unknown>;
      } = {},
    ) => {
      link.emit(
        { type: 'chat.spawned', chatId, hostId, folder: `/w/${chatId}` } as WireEvent,
        hostId,
      );
      link.emit(
        {
          type: 'chat.state',
          chatId,
          hostId,
          name: opts.name ?? null,
          status: 'active',
          pinned: false,
          folder: `/w/${chatId}`,
          permissionMode: 'default',
          lastUpdated: opts.lastUpdated ?? 100,
          ...opts.state,
        } as WireEvent,
        hostId,
      );
      (opts.messages ?? []).forEach((m, seq) =>
        link.emit({ type: 'chat.message', chatId, seq, ...m } as WireEvent, hostId),
      );
    };
    return { built, link, registry, get, body, chat };
  }

  it('refuses an unauthenticated caller', async () => {
    const { built } = await boot();
    try {
      const res = await built.app.inject({ method: 'GET', url: '/api/chats/search?q=boiler' });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('refuses a query under two characters, out-of-range paging and nonsense flags', async () => {
    const { built, get } = await boot();
    try {
      expect((await get('q=b')).statusCode).toBe(400);
      expect((await get('q=boiler&limit=0')).statusCode).toBe(400);
      expect((await get('q=boiler&offset=-1')).statusCode).toBe(400);
      for (const flag of ['fullText', 'includeArchived', 'includeHidden']) {
        expect((await get(`q=boiler&${flag}=maybe`)).statusCode).toBe(400);
      }
      expect((await get('q=boiler&exclude=archived,nope')).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('searches every chat from the record, an offline host’s included, never asking a host', async () => {
    const { built, link, body, chat } = await boot();
    try {
      chat('pi-chat', 'pi', {
        lastUpdated: 300,
        messages: [
          { role: 'user', content: 'rotate the boiler keys', createdAt: 1_700_000_000_000 },
          { role: 'assistant', content: 'done' },
        ],
      });
      chat('mac-chat', 'mac', {
        lastUpdated: 200,
        messages: [{ role: 'assistant', content: 'the boiler from the mac' }],
      });
      chat('d1-chat', 'd1', { name: 'Boiler service', lastUpdated: 100 });
      chat('quiet', 'd1', { messages: [{ role: 'user', content: 'kettle' }] });
      const sentBefore = link.sent.length;
      const res = await body('q=boiler');
      expect(res.hits.map((h) => h.chatId)).toEqual(['d1-chat', 'pi-chat', 'mac-chat']);
      expect(res.total).toBe(3);
      expect(res.hits[1]!.snippet).toMatchObject({
        role: 'user',
        seq: 0,
        createdAt: 1_700_000_000_000,
      });
      expect(res.hits[0]).toMatchObject({ nameMatch: true, messageMatches: 0, snippet: null });
      expect('mirrored' in res.hits[0]!).toBe(false);
      // Every host is named, as searched, with its count of chats.
      expect(res.hosts).toEqual([
        { hostId: 'd1', hostName: null, state: 'searched', searchedChats: 2 },
        { hostId: 'mac', hostName: 'MacBook', state: 'searched', searchedChats: 1 },
        { hostId: 'pi', hostName: null, state: 'searched', searchedChats: 1 },
      ]);
      expect(link.sent.slice(sentBefore).filter((s) => s.event.type.includes('search'))).toEqual(
        [],
      );
    } finally {
      await built.app.close();
    }
  });

  it('matches a fragment of a word, a pasted chat id, and only names under three characters', async () => {
    const { built, body, chat } = await boot();
    try {
      chat('pi-chat', 'pi', { messages: [{ role: 'user', content: 'the boilermaker' }] });
      chat('named', 'd1', { name: 'ok notes', messages: [{ role: 'user', content: 'ok then' }] });
      expect((await body('q=ilerma')).hits.map((h) => h.chatId)).toEqual(['pi-chat']);
      expect((await body('q=PI-CHAT')).hits.map((h) => h.chatId)).toEqual(['pi-chat']);
      const short = await body('q=ok');
      expect(short.hits.map((h) => h.chatId)).toEqual(['named']);
      expect(short.hits[0]).toMatchObject({ nameMatch: true, snippet: null });
    } finally {
      await built.app.close();
    }
  });

  it('ranks a name match above a newer message match', async () => {
    const { built, body, chat } = await boot();
    try {
      chat('said', 'd1', { lastUpdated: 900, messages: [{ role: 'user', content: 'boiler' }] });
      chat('named', 'd1', { name: 'Boiler', lastUpdated: 100 });
      expect((await body('q=boiler')).hits.map((h) => h.chatId)).toEqual(['named', 'said']);
    } finally {
      await built.app.close();
    }
  });

  it('searches every group, counts each before exclude, and leaves excluded ones out', async () => {
    const { built, body, chat } = await boot();
    try {
      chat('act', 'd1', { name: 'boiler act' });
      chat('arch', 'd1', { name: 'boiler a', state: { status: 'archived' } });
      chat('hid', 'd1', { name: 'boiler h', state: { hidden: true } });
      chat('snz', 'd1', { name: 'boiler s', state: { snoozedUntil: Date.now() + 3_600_000 } });
      const all = await body('q=boiler&exclude=');
      expect(all.hits).toHaveLength(4);
      expect(all.counts).toEqual({ active: 1, snoozed: 1, archived: 1, hidden: 1 });
      const some = await body('q=boiler&exclude=archived,hidden');
      expect(some.hits.map((h) => h.chatId).sort()).toEqual(['act', 'snz']);
      expect(some.total).toBe(2);
      expect(some.counts).toEqual(all.counts);
    } finally {
      await built.app.close();
    }
  });

  it("excludes nothing by default; an older client's false flags leave their group out; fullText is ignored", async () => {
    const { built, body, chat } = await boot();
    try {
      chat('arch', 'd1', { name: 'boiler a', state: { status: 'archived' } });
      chat('hid', 'd1', { name: 'boiler h', state: { hidden: true } });
      chat('said', 'd1', { messages: [{ role: 'user', content: 'boiler' }] });
      const ids = async (qs: string): Promise<string[]> =>
        (await body(qs)).hits.map((h) => h.chatId).sort();
      expect(await ids('q=boiler')).toEqual(['arch', 'hid', 'said']);
      expect(await ids('q=boiler&fullText=false')).toEqual(['arch', 'hid', 'said']);
      expect(await ids('q=boiler&includeArchived=false&includeHidden=true')).toEqual([
        'hid',
        'said',
      ]);
      expect(await ids('q=boiler&includeArchived=1&includeHidden=0')).toEqual(['arch', 'said']);
    } finally {
      await built.app.close();
    }
  });

  it('never returns the Manager', async () => {
    const { built, body, chat } = await boot();
    try {
      chat('thread_manager', 'd1', { name: 'boiler manager' });
      expect((await body('q=boiler')).hits).toEqual([]);
    } finally {
      await built.app.close();
    }
  });

  it('pages the ranked list', async () => {
    const { built, body, chat } = await boot();
    try {
      for (let i = 0; i < 5; i++)
        chat(`c${i}`, 'd1', { name: `boiler ${i}`, lastUpdated: 100 + i });
      const first = await body('q=boiler&limit=2');
      expect(first.hits.map((h) => h.chatId)).toEqual(['c4', 'c3']);
      expect(first.nextOffset).toBe(2);
      const last = await body('q=boiler&limit=2&offset=4');
      expect(last.hits.map((h) => h.chatId)).toEqual(['c0']);
      expect(last.nextOffset).toBeNull();
      expect(last.total).toBe(5);
    } finally {
      await built.app.close();
    }
  });

  it("tags a job-spawned chat with its job from the server's registry", async () => {
    const { built, body, chat } = await boot();
    try {
      chat('jobbed', 'd1', { name: 'boiler job' });
      const row = built.chatRegistry.get('jobbed')!;
      (row as { jobId: string | null }).jobId = 'job-1';
      expect((await body('q=boiler')).hits[0]!.jobId).toBe('job-1');
    } finally {
      await built.app.close();
    }
  });

  it('answers from the index kept before this start', async () => {
    searchStore(dir).commit({
      type: 'chat.message',
      chatId: 'pi-old',
      seq: 3,
      role: 'assistant',
      content: 'the boiler was serviced in March',
    } as WireEvent);
    const { built, body, link } = await boot();
    try {
      link.emit(
        { type: 'chat.spawned', chatId: 'pi-old', hostId: 'pi', folder: '/srv' } as WireEvent,
        'pi',
      );
      const res = await body('q=serviced');
      expect(res.hits.map((h) => [h.chatId, h.snippet?.seq])).toEqual([['pi-old', 3]]);
    } finally {
      await built.app.close();
    }
  });
});
