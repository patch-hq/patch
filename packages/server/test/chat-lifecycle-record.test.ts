// What the server records about a chat's lifecycle and transcript for the
// chat query: archivedAt / deletedAt stamped when it sees the change, and
// messageCount kept by the log store (spec/04 § Chat model).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { ChatRegistry } from '../src/chat-registry.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { HostIngest } from '../src/host-ingest.js';
import { backfillMessageCounts } from '../src/message-count-backfill.js';
import { seedChat } from './helpers/seed-chats.js';

const log = { warn: () => undefined, error: () => undefined, info: () => undefined };
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'patch-record-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const state = (
  chatId: string,
  status: 'active' | 'archived' | 'deleted',
  lastUpdated = 2,
): WireEvent => ({
  type: 'chat.state',
  permissionMode: 'auto',
  chatId,
  lastUpdated,
  status,
});

describe('archivedAt and deletedAt', () => {
  function clocked() {
    let now = 1000;
    const reg = new ChatRegistry({ logger: log, now: () => now });
    return { reg, at: (t: number) => void (now = t) };
  }

  it('are stamped when a chat the server held is seen entering the status', () => {
    const { reg, at } = clocked();
    seedChat(reg, 'c1');
    at(2000);
    reg.observe(state('c1', 'archived'));
    expect(reg.get('c1')?.archivedAt).toBe(2000);
    at(3000);
    reg.observe(state('c1', 'deleted'));
    expect(reg.get('c1')).toMatchObject({ deletedAt: 3000 });
    expect(reg.get('c1')?.archivedAt).toBeUndefined();
  });

  it('are kept while the chat stays and cleared when it leaves', () => {
    const { reg, at } = clocked();
    seedChat(reg, 'c1');
    at(2000);
    reg.observe(state('c1', 'archived'));
    at(5000);
    reg.observe(state('c1', 'archived', 9));
    expect(reg.get('c1')?.archivedAt).toBe(2000);
    reg.observe(state('c1', 'active', 10));
    expect(reg.get('c1')?.archivedAt).toBeUndefined();
  });

  it('are not guessed for a chat first seen already archived or deleted', () => {
    const { reg } = clocked();
    seedChat(reg, 'was-archived', { status: 'archived' });
    seedChat(reg, 'was-deleted', { status: 'deleted' });
    reg.seed([{ ...reg.get('was-archived')!, chatId: 'seeded' }]);
    expect(reg.get('was-archived')?.archivedAt).toBeUndefined();
    expect(reg.get('was-deleted')?.deletedAt).toBeUndefined();
    expect(reg.get('seeded')?.archivedAt).toBeUndefined();
  });

  it('follow a delete and a restore made through the server before the host echoes', () => {
    const { reg, at } = clocked();
    seedChat(reg, 'c1');
    at(4000);
    reg.setDeleted('c1', true);
    expect(reg.get('c1')).toMatchObject({ status: 'deleted', deletedAt: 4000 });
    at(5000);
    reg.observe(state('c1', 'deleted', 3));
    expect(reg.get('c1')?.deletedAt).toBe(4000);
    reg.setDeleted('c1', false);
    expect(reg.get('c1')?.deletedAt).toBeUndefined();
  });

  it('survive a restart and reach surfaces on the chat’s state', () => {
    const dir = tmp();
    const path = join(dir, 'chat-index.jsonl');
    const first = new ChatRegistry({ logger: log, now: () => 7, persistPath: path });
    seedChat(first, 'c1');
    first.observe(state('c1', 'archived'));
    first.flush();
    const second = new ChatRegistry({ logger: log, persistPath: path });
    expect(second.get('c1')?.archivedAt).toBe(7);
    expect(second.stateEventFor('c1')).toMatchObject({ archivedAt: 7 });
  });

  it('are carried through the merge of an unrelated update', () => {
    const { reg, at } = clocked();
    seedChat(reg, 'c1');
    at(2000);
    reg.observe(state('c1', 'archived'));
    reg.observe({ ...state('c1', 'archived', 8), name: 'renamed' } as WireEvent);
    expect(reg.get('c1')).toMatchObject({ name: 'renamed', archivedAt: 2000 });
  });
});

const message = (chatId: string, seq: number, role: 'user' | 'assistant', content = `m${seq}`) =>
  ({ type: 'chat.message', chatId, seq, role, content }) as unknown as WireEvent;

describe('messageCount', () => {
  it('counts user and assistant messages as they commit', () => {
    const store = new ChatLogStore({ logger: log, dataDir: tmp() });
    expect(store.messageCount('c1')).toBeNull();
    store.commit(message('c1', 0, 'user'));
    expect(store.messageCount('c1')).toBe(1);
    store.commit(message('c1', 1, 'assistant'));
    store.commit(message('c1', 1, 'assistant'));
    store.commit({
      type: 'chat.turn_started',
      chatId: 'c1',
      turnId: 't',
      seq: 2,
    } as unknown as WireEvent);
    expect(store.messageCount('c1')).toBe(2);
  });

  it('is the same after a restart, which counts the record once', () => {
    const dir = tmp();
    const a = new ChatLogStore({ logger: log, dataDir: dir });
    for (let i = 0; i < 5; i++) a.commit(message('c1', i, i % 2 ? 'assistant' : 'user'));
    const b = new ChatLogStore({ logger: log, dataDir: dir });
    expect(b.messageCount('c1')).toBe(5);
    b.commit(message('c1', 5, 'user'));
    expect(b.messageCount('c1')).toBe(6);
    expect(new ChatLogStore({ logger: log, dataDir: dir }).messageCount('c1')).toBe(6);
  });

  it('counts an edited message once', () => {
    const store = new ChatLogStore({ logger: log, dataDir: tmp() });
    store.commit(message('c1', 0, 'user', 'first'));
    expect(store.messageCount('c1')).toBe(1);
    store.commit(message('c1', 0, 'user', 'edited'));
    expect(store.messageCount('c1')).toBe(1);
  });

  it('is mirrored onto the chat’s row as host events are ingested', () => {
    const chatLogStore = new ChatLogStore({ logger: log, dataDir: tmp() });
    const chatRegistry = new ChatRegistry({ logger: log });
    seedChat(chatRegistry, 'c1');
    const ingest = new HostIngest({ chatLogStore, chatRegistry, logger: log as never });
    ingest.record(message('c1', 0, 'user'));
    ingest.record(message('c1', 1, 'assistant'));
    expect(chatRegistry.get('c1')?.messageCount).toBe(2);
    expect(chatRegistry.stateEventFor('c1')).toMatchObject({ messageCount: 2 });
  });

  it('is absent where the server holds no record, and a filter on it never matches', () => {
    const chatRegistry = new ChatRegistry({ logger: log });
    seedChat(chatRegistry, 'bare');
    expect(chatRegistry.get('bare')?.messageCount).toBeUndefined();
    expect(chatRegistry.list({ section: 'all', filters: { messages: { min: 0 } } })).toEqual([]);
  });

  it('is filled in at start for rows that predate it', async () => {
    const chatLogStore = new ChatLogStore({ logger: log, dataDir: tmp() });
    const chatRegistry = new ChatRegistry({ logger: log });
    seedChat(chatRegistry, 'old');
    seedChat(chatRegistry, 'no-record');
    for (let i = 0; i < 3; i++) chatLogStore.commit(message('old', i, 'user'));
    await backfillMessageCounts(chatRegistry, chatLogStore, log);
    expect(chatRegistry.get('old')?.messageCount).toBe(3);
    expect(chatRegistry.get('no-record')?.messageCount).toBeUndefined();
  });
});
