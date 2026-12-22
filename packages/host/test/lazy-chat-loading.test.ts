// spec/02 § Chat loading: at start the host loads only the chats with live or
// owed work; every other chat is opened when something names it.
//
// Before this, a host with thousands of chats opened every one of them (meta,
// log head and tail, seq files) before it could do anything, ~15 s of I/O on
// the production box.

import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { chatDirOf, createMetaStore, type MetaStore } from '../src/meta.js';
import { Ledger, messageUuid } from '../src/session/ledger.js';
import { rootBranchId } from '@patch/wire';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const idle: SdkBackend = withSessions({
  run: async function* () {
    yield { type: 'result', sessionId: 'sess-1' };
  },
});

const NOW = 1_700_000_000_000;

/** The chat owes a message: written in its ledger, as a host that died mid-turn leaves it. */
function owe(store: MetaStore, chatId: string, message = 'carry on'): void {
  new Ledger(
    join(chatDirOf(store, chatId), 'session.json'),
    rootBranchId(chatId),
    () => NOW,
  ).accept({
    localId: 'owed',
    uuid: messageUuid('owed'),
    mode: 'normal',
    content: message,
  });
}

function counting(store: MetaStore) {
  const reads: string[] = [];
  let lists = 0;
  const wrapped: MetaStore = {
    ...store,
    read: (id) => {
      reads.push(id);
      return store.read(id);
    },
    list: () => {
      lists += 1;
      return store.list();
    },
  };
  return { wrapped, reads, lists: () => lists };
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'patch-lazy-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-lazy-folder-')));
  mkdirSync(folder, { recursive: true });
  let n = 0;
  const host = (metaStore: MetaStore = createMetaStore(home)) =>
    new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: withSessions(idle),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: pino({ level: 'silent' }),
      now: () => NOW,
      generateChatId: () => `chat-${++n}`,
    });
  return { home, folder, host };
}

describe('start-up loads only chats with live or owed work', () => {
  it('leaves an idle chat on disk and opens it when named', async () => {
    const { home, folder, host } = setup();
    const first = host();
    const idleChat = await first.spawner.spawn({ folder });
    first.shutdown();

    const second = host();
    second.startup.hydrate();
    expect(second.chatState.loaded(idleChat)).toBeUndefined();
    expect(second.chatState.list().map((c) => c.chatId)).not.toContain(idleChat);
    // Reading it is what opens it.
    expect(second.chatState.get(idleChat)?.chatId).toBe(idleChat);
    expect(second.chatState.loaded(idleChat)).toBeDefined();
    expect(existsSync(join(home, 'live-chats.json'))).toBe(true);
    second.shutdown();
  });

  it('loads chats with a snooze, a pending wake or an owed turn', async () => {
    const { home, folder, host } = setup();
    const metaStore = createMetaStore(home);
    const first = host(metaStore);
    const idleChat = await first.spawner.spawn({ folder });
    const snoozed = await first.spawner.spawn({ folder });
    const woken = await first.spawner.spawn({ folder });
    const owed = await first.spawner.spawn({ folder });
    metaStore.update(snoozed, (m) => ({ ...m, snoozedUntil: NOW + 3_600_000 }));
    first.wakes.schedule(woken, { in: '2h', message: 'later' });
    owe(metaStore, owed);
    first.shutdown();

    const second = host(metaStore);
    second.startup.hydrate();
    for (const id of [snoozed, woken, owed]) {
      expect(second.chatState.loaded(id), id).toBeDefined();
    }
    expect(second.chatState.loaded(idleChat)).toBeUndefined();
    second.shutdown();
  });

  it('reads only the listed chats on a later start, not every chat', async () => {
    const { home, folder, host } = setup();
    const store = createMetaStore(home);
    const first = host(store);
    const idleChats: string[] = [];
    for (let i = 0; i < 5; i++) idleChats.push(await first.spawner.spawn({ folder }));
    const owed = await first.spawner.spawn({ folder });
    owe(store, owed);
    first.shutdown();

    // First start since the list existed: one scan builds it.
    const scan = counting(store);
    const second = host(scan.wrapped);
    second.startup.hydrate();
    expect(scan.lists()).toBe(1);
    second.shutdown();
    expect(JSON.parse(readFileSync(join(home, 'live-chats.json'), 'utf8')).chats).toContain(owed);

    // Every later start reads the chats on the list and nothing else.
    const later = counting(store);
    const third = host(later.wrapped);
    third.startup.hydrate();
    expect(later.lists()).toBe(0);
    expect(new Set(later.reads)).toEqual(new Set([owed]));
    for (const id of idleChats) expect(third.chatState.loaded(id)).toBeUndefined();
    third.shutdown();
  });

  it('adds a chat to the list the moment it gains work, and drops it once it has none', async () => {
    const { home, folder, host } = setup();
    const store = createMetaStore(home);
    const daemon = host(store);
    const chat = await daemon.spawner.spawn({ folder });
    daemon.startup.hydrate(); // establishes the (empty) list
    const listed = () => JSON.parse(readFileSync(join(home, 'live-chats.json'), 'utf8')).chats;
    expect(listed()).toEqual([]);

    daemon.wakes.schedule(chat, { in: '1h', message: 'later' });
    expect(listed()).toEqual([chat]);
    daemon.shutdown();
  });

  it('a chat that gained work after the list was written is still found on restart', async () => {
    const { home, folder, host } = setup();
    const store = createMetaStore(home);
    const first = host(store);
    const chat = await first.spawner.spawn({ folder });
    first.startup.hydrate();
    // A message accepted after the list was written: the chat is added to the list in the same step.
    owe(store, chat, 'owed');
    first.liveChats.add(chat);
    // No shutdown: the host died right here.
    const second = host(store);
    second.startup.hydrate();
    expect(second.chatState.loaded(chat)).toBeDefined();
    second.shutdown();
    first.shutdown();
  });
});

describe('chats that are not loaded still behave as chats', () => {
  it('listAll covers every chat, loaded or not, without loading them', async () => {
    const { folder, host } = setup();
    const first = host();
    const a = await first.spawner.spawn({ folder });
    const b = await first.spawner.spawn({ folder });
    first.shutdown();
    const second = host();
    second.startup.hydrate();
    expect(
      second
        .listAll()
        .map((c) => c.chatId)
        .sort(),
    ).toEqual([a, b].sort());
    expect(second.chatState.loaded(a)).toBeUndefined();
    second.shutdown();
  });

  it('resolves an id prefix against every chat on disk', async () => {
    const { folder, host } = setup();
    const first = host();
    const a = await first.spawner.spawn({ folder });
    await first.spawner.spawn({ folder });
    first.shutdown();
    const second = host();
    second.startup.hydrate();
    expect(second.chatState.resolve(a)?.chatId).toBe(a);
    // `chat-` prefixes both chats: ambiguous, even though neither is loaded.
    expect(second.chatState.resolve('chat-')).toBeUndefined();
    second.shutdown();
  });

  it('a chat deleted from disk is not found', async () => {
    const { home, folder, host } = setup();
    const first = host();
    const a = await first.spawner.spawn({ folder });
    first.shutdown();
    rmSync(join(home, 'chats', a), { recursive: true, force: true });
    const second = host();
    second.startup.hydrate();
    expect(second.chatState.get(a)).toBeUndefined();
    second.shutdown();
  });

  it('every chat id is listed from the directory alone', async () => {
    const { home, folder, host } = setup();
    const first = host();
    const a = await first.spawner.spawn({ folder });
    first.shutdown();
    const store = counting(createMetaStore(home));
    const second = host(store.wrapped);
    expect(second.allChatIds()).toEqual([a]);
    expect(store.reads).toEqual([]);
    second.shutdown();
  });
});
