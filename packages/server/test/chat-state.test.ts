// What the server holds of a live chat: a host's frames change the row, the status is derived from the facts,
// and every change is in the roster by the time it is awaited.

import type { WireEvent } from '@patch/wire';
import { describe, expect, it } from 'vitest';
import { LiveChatState } from '../src/live-chat-state.js';
import type { AwayHost } from '../src/chat-status.js';
import { Roster } from '../src/roster.js';
import { openDb } from './records/fixture.js';

const NOW = 1_000_000_000;
const warnings: unknown[][] = [];
const logger = {
  warn: (...a: unknown[]) => void warnings.push(a),
  error: (...a: unknown[]) => {
    throw new Error(JSON.stringify(a));
  },
};

async function build(roster?: Roster) {
  const r = roster ?? new Roster(await openDb(), () => NOW);
  const state = new LiveChatState({ roster: r, logger, now: () => NOW });
  return { roster: r, state };
}

const spawned = (chatId: string, hostId = 'h1'): WireEvent =>
  ({ type: 'chat.spawned', chatId, hostId, folder: '/p/a' }) as WireEvent;

const chatState = (chatId: string, over: Record<string, unknown> = {}): WireEvent =>
  ({
    type: 'chat.state',
    chatId,
    hostId: 'h1',
    permissionMode: 'auto',
    lastUpdated: NOW,
    status: 'active',
    ...over,
  }) as WireEvent;

const facts = (chatId: string, turns: unknown[] = []): WireEvent =>
  ({
    type: 'host.chat_facts',
    hostId: 'h1',
    complete: true,
    chats: [{ chatId, ...restFacts, turns }],
  }) as WireEvent;

const restFacts = {
  turns: [],
  requests: [],
  pending: 0,
  owed: null,
  retrying: null,
  declaredQuestion: false,
  toolSince: null,
  failed: null,
  accountId: null,
};

async function spawn(state: LiveChatState, chatId: string): Promise<void> {
  await state.open(chatId);
  await state.observe(spawned(chatId));
}

describe('ChatState', () => {
  it('writes a spawned chat and its changes through, each at a later place in the feed', async () => {
    const { state, roster } = await build();
    await spawn(state, 'a');
    const first = (await roster.get('a'))!;
    expect(first).toMatchObject({ hostId: 'h1', folder: '/p/a', chatStatus: { state: 'idle' } });
    await state.observe(chatState('a', { name: 'Renamed' }));
    const second = (await roster.get('a'))!;
    expect(second.name).toBe('Renamed');
    expect(second.feedPos!).toBeGreaterThan(first.feedPos!);
    expect(state.held('a')?.feedPos).toBe(second.feedPos);
  });

  it('settles when a host snapshot arrives as the server stops, even though its write is dropped', async () => {
    const { state } = await build();
    await spawn(state, 'a');
    state.stop();
    // The snapshot opens the chat and writes it: the write is dropped (the database is closing) and never settles.
    void state.observe(facts('a', [{ turnId: 't1', startedAt: NOW, endedAt: null }]));
    const outcome = await Promise.race([
      state.settled().then(() => 'settled'),
      new Promise((r) => setTimeout(() => r('hung'), 500)),
    ]);
    expect(outcome).toBe('settled');
    await new Promise((r) => setTimeout(r, 50));
    await state.settled();
    // Dropping writes while stopping is expected, so it must not be an error line (those are auto-filed as bugs).
    expect(JSON.stringify(warnings)).toContain('began stopping');
  });

  it('leaves a read unanswered once the server has stopped, rather than failing on a closed database', async () => {
    const reads: ((err: Error) => void)[] = [];
    const roster = {
      get: () => new Promise((_resolve, reject) => void reads.push(reject)),
    } as unknown as Roster;
    const { state } = await build(roster);
    let answered = false;
    const note = (): void => void (answered = true);
    void state.open('out-already').then(note, note);
    await new Promise((r) => setImmediate(r));
    state.stop();
    reads[0]!(new Error('database is closed'));
    void state.open('asked-after').then(note, note);
    await new Promise((r) => setTimeout(r, 20));
    expect(answered).toBe(false);
    expect(reads).toHaveLength(1);
  });

  it('ignores a state frame for a chat with no row, and a frame applied twice', async () => {
    const { state, roster } = await build();
    await state.observe(chatState('ghost'));
    expect(await roster.get('ghost')).toBeUndefined();
    await spawn(state, 'a');
    const frame = chatState('a', { name: 'x' });
    await state.observe(frame);
    const pos = (await roster.get('a'))!.feedPos;
    await state.observe(frame);
    expect((await roster.get('a'))!.feedPos).toBe(pos);
  });

  it('sees the second of two quick frames on top of the first', async () => {
    const { state, roster } = await build();
    await spawn(state, 'a');
    const writes = [
      state.observe(chatState('a', { name: 'one', preview: 'p' })),
      state.observe(chatState('a', { lastUpdated: NOW + 1 })),
    ];
    await Promise.all(writes);
    expect(await roster.get('a')).toMatchObject({
      name: 'one',
      preview: 'p',
      lastUpdated: NOW + 1,
    });
  });

  it('derives the status from a host snapshot, and tells the listeners', async () => {
    const { state, roster } = await build();
    await spawn(state, 'a');
    const heard: string[] = [];
    state.onStatus((e) => heard.push(e.chatStatus?.state ?? ''));
    await state.observe(facts('a', [{ turnId: 't', since: NOW }]));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('running');
    expect(state.midTurnChatIds('h1')).toEqual(['a']);
    await state.observe(facts('a'));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('idle');
    expect(state.midTurnChatIds('h1')).toEqual([]);
    expect(heard).toEqual(['running', 'idle']);
  });

  it('reads a chat spawned with a first turn as running from its birth until the host shows work', async () => {
    const { state, roster } = await build();
    await state.open('a');
    state.expectSpawn('a', { jobId: 'j1', owesFirstTurn: true });
    await state.observe(spawned('a'));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('running');
    // The host saying the chat holds nothing yet is not its first turn.
    await state.observe(facts('a'));
    await state.observe(chatState('a'));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('running');
    await state.observe(facts('a', [{ turnId: 't', since: NOW }]));
    await state.observe(facts('a'));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('idle');
  });

  it('reads a spawned chat as idle once a frame says its first turn ended, with no busy fact ever seen', async () => {
    const { state, roster } = await build();
    await state.open('a');
    state.expectSpawn('a', { jobId: 'j1', owesFirstTurn: true });
    await state.observe(spawned('a'));
    await state.observe(chatState('a', { turnSummary: 'done' }));
    expect((await roster.get('a'))?.chatStatus?.state).toBe('idle');
  });

  it('forgets a spawn the host refused, so its chat is not owed a turn it will never run', async () => {
    const { state, roster } = await build();
    state.expectSpawn('a', { jobId: 'j1', owesFirstTurn: true });
    await state.observe({
      type: 'chat.error',
      chatId: 'a',
      error: { code: 'folder_not_found', message: 'no' },
      seq: -1,
    } as WireEvent);
    await state.observe(spawned('a'));
    expect((await roster.get('a'))?.chatStatus?.state).not.toBe('running');
    expect((await roster.get('a'))?.jobId).toBeNull();
  });

  it('tells a host synced once its complete facts are applied, not for an incremental one', async () => {
    const { state } = await build();
    await spawn(state, 'a');
    const synced: string[] = [];
    state.onHostSynced((h) => synced.push(h));
    await state.observe({ ...facts('a'), complete: false } as WireEvent);
    expect(synced).toEqual([]);
    await state.observe(facts('a'));
    expect(synced).toEqual(['h1']);
  });

  it('learns a host lacks a chat only from its owner, and forgets it when the host next speaks of it', async () => {
    const { state } = await build();
    await spawn(state, 'a');
    await state.hostLacks('a', 'h2', 'gone');
    expect(state.lostOnHost('a')).toBe(false);
    await state.hostLacks('a', 'h1', 'gone');
    expect(state.lostOnHost('a')).toBe(true);
    expect(state.held('a')?.chatStatus).toMatchObject({
      state: 'failed',
      reason: 'chat_not_found',
      message: 'gone',
    });
    await state.observe(chatState('a'));
    expect(state.lostOnHost('a')).toBe(false);
    await state.hostLacks('a', 'h1', 'gone');
    await state.observe(facts('a'));
    expect(state.lostOnHost('a')).toBe(false);
  });

  it('puts a chat the host no longer names at rest, even after a restart lost its facts', async () => {
    const { state, roster } = await build();
    await spawn(state, 'a');
    await state.observe(facts('a', [{ turnId: 't', since: NOW }]));
    await state.settled();
    const restarted = new LiveChatState({ roster, logger, now: () => NOW });
    await restarted.observe({
      type: 'host.chat_facts',
      hostId: 'h1',
      complete: true,
      chats: [],
    } as WireEvent);
    expect((await roster.get('a'))?.chatStatus?.state).toBe('idle');
  });

  it('reads the chats of an away host as away, and back again once the host speaks', async () => {
    const { state, roster } = await build();
    let away: AwayHost | null = null;
    state.connect({ awayOf: () => away });
    for (const id of ['a', 'b']) await spawn(state, id);
    for (const id of ['a', 'b']) await state.observe(chatState(id, { lastUpdated: NOW }));
    away = { kind: 'offline', since: NOW, hostName: 'Mac' };
    const events = await state.hostAwayChanged('h1');
    expect(events.map((e) => e.chatId).sort()).toEqual(['a', 'b']);
    expect((await roster.get('a'))?.chatStatus?.state).toBe('host_offline');
    away = null;
    await state.observe({
      type: 'host.chat_facts',
      hostId: 'h1',
      complete: true,
      chats: [],
    } as WireEvent);
    expect((await roster.get('a'))?.chatStatus?.state).toBe('idle');
  });

  it('tells each chat as it reads away, and never lets that overtake the host coming back', async () => {
    const { state, roster } = await build();
    for (const id of ['a', 'b']) await spawn(state, id);
    for (const id of ['a', 'b']) await state.observe(chatState(id, { lastUpdated: NOW }));
    await state.observe(facts('a', [{ turnId: 't', since: NOW }]));
    await state.settled();
    const away: AwayHost = { kind: 'restarting', since: NOW, hostName: 'Mac' };
    const heard: string[] = [];
    state.onStatus((e) => heard.push(`${e.chatId}:${e.chatStatus?.state}`));
    const walk = state.hostAwayChanged('h1', away);
    const back = state.observe(facts('a', [{ turnId: 't', since: NOW }]));
    await Promise.all([walk, back]);
    expect(heard.filter((h) => h.startsWith('a:'))).toEqual(['a:host_restarting', 'a:running']);
    expect(heard).toContain('b:host_restarting');
    expect((await roster.get('a'))?.chatStatus?.state).toBe('running');
    expect((await roster.get('b'))?.chatStatus?.state).toBe('idle');
  });

  it('leaves a chat nobody has used lately alone when its host goes away', async () => {
    const { state, roster } = await build();
    await spawn(state, 'old');
    await state.observe(chatState('old', { lastUpdated: 5 }));
    state.connect({ awayOf: () => ({ kind: 'offline', since: NOW, hostName: 'Mac' }) });
    expect(await state.hostAwayChanged('h1')).toEqual([]);
    expect((await roster.get('old'))?.chatStatus?.state).toBe('idle');
  });

  it('reads an old idle chat as host-away the moment something opens it', async () => {
    const { state, roster } = await build();
    await spawn(state, 'old');
    await state.observe(chatState('old', { lastUpdated: 5 }));
    const { state: later } = await build(roster);
    later.connect({ awayOf: () => ({ kind: 'offline', since: NOW, hostName: 'Mac' }) });
    expect((await later.open('old'))?.chatStatus?.state).toBe('host_offline');
  });

  it('keeps a held message that expired failing, across a restart', async () => {
    const { state, roster } = await build();
    await spawn(state, 'a');
    await state.markHeldExpired('a', 'nobody picked it up');
    const failed = (await roster.get('a'))!.chatStatus;
    expect(failed).toMatchObject({ state: 'failed', reason: 'held_message_expired' });
    const restarted = new LiveChatState({ roster, logger, now: () => NOW });
    await restarted.observe({
      type: 'host.chat_facts',
      hostId: 'h1',
      complete: true,
      chats: [],
    } as WireEvent);
    expect((await roster.get('a'))?.chatStatus).toMatchObject({ state: 'failed' });
  });

  it('says once per tick which chats moved section', async () => {
    const { state } = await build();
    const ticks: string[][] = [];
    state.onSectionsMoved((moved) => ticks.push(moved.map((r) => r.chatId)));
    await spawn(state, 'a');
    await spawn(state, 'b');
    await state.changeByPerson('a', { type: 'chat.delete_request', chatId: 'a', deleted: true });
    await state.changeByPerson('b', { type: 'chat.delete_request', chatId: 'b', deleted: true });
    expect(ticks.flat()).toEqual(['a', 'b']);
  });

  it('holds at most its capacity of rows but never loses a write', async () => {
    const { state, roster } = await build();
    for (let i = 0; i < 520; i++) await spawn(state, `c${i}`);
    await state.settled();
    expect(await roster.get('c0')).toBeDefined();
    expect(state.held('c0')).toBeUndefined();
    expect((await state.open('c0'))?.chatId).toBe('c0');
  });

  it('links a continuation, finds a spawn by its local id and rehomes a chat', async () => {
    const { state, roster } = await build();
    await spawn(state, 'old');
    await spawn(state, 'new');
    await state.linkContinuation('new', 'old');
    expect(await roster.get('new')).toMatchObject({ continuedFrom: 'old' });
    expect(await roster.get('old')).toMatchObject({ continuedIn: 'new' });
    await state.recordSpawnLocalId('new', 'local');
    expect((await roster.bySpawnLocalId('local'))?.chatId).toBe('new');
    const event = await state.rehome('new', 'h2', '/p/b');
    expect(event).toMatchObject({ hostId: 'h2', folder: '/p/b' });
    expect(await state.rehome('nobody', 'h2', '/x')).toBeNull();
  });
});
