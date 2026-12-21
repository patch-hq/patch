// What the server records about a chat's lifecycle and transcript for the
// chat query: archivedAt / deletedAt stamped when it sees the change, and
// messageCount kept from the record (spec/04 § Chat model).
import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { HostIngest } from '../src/host-ingest.js';
import { seedChat, stateRig } from './helpers/chat-state-rig.js';

const log = { warn: () => undefined, error: () => undefined, info: () => undefined };

const state = (
  chatId: string,
  status: 'active' | 'archived' | 'deleted',
  lastUpdated = 2,
): WireEvent => ({
  type: 'chat.state',
  permissionMode: 'auto',
  chatId,
  lastUpdated,
  createdAt: 1,
  status,
});

async function seedReported(rig: Parameters<typeof seedChat>[0], chatId: string): Promise<void> {
  await seedChat(rig, chatId);
  await rig.observe(state(chatId, 'active'));
}

describe('archivedAt and deletedAt', () => {
  async function clocked() {
    let now = 1000;
    const rig = await stateRig({ now: () => now });
    return { rig, at: (t: number) => void (now = t) };
  }

  it('are stamped when a chat the server held is seen entering the status', async () => {
    const { rig, at } = await clocked();
    await seedReported(rig, 'c1');
    at(2000);
    await rig.observe(state('c1', 'archived'));
    expect(rig.get('c1')?.archivedAt).toBe(2000);
    at(3000);
    await rig.observe(state('c1', 'deleted'));
    expect(rig.get('c1')).toMatchObject({ deletedAt: 3000 });
    expect(rig.get('c1')?.archivedAt).toBeUndefined();
  });

  it('are kept while the chat stays and cleared when it leaves', async () => {
    const { rig, at } = await clocked();
    await seedReported(rig, 'c1');
    at(2000);
    await rig.observe(state('c1', 'archived'));
    at(5000);
    await rig.observe(state('c1', 'archived', 9));
    expect(rig.get('c1')?.archivedAt).toBe(2000);
    await rig.observe(state('c1', 'active', 10));
    expect(rig.get('c1')?.archivedAt).toBeUndefined();
  });

  it('are not guessed for a chat first seen already archived or deleted', async () => {
    const { rig } = await clocked();
    await seedChat(rig, 'was-archived', { status: 'archived' });
    await seedChat(rig, 'was-deleted', { status: 'deleted' });
    expect(rig.get('was-archived')?.archivedAt).toBeUndefined();
    expect(rig.get('was-deleted')?.deletedAt).toBeUndefined();
  });

  it('follow a delete and a restore made through the server before the host echoes', async () => {
    const { rig, at } = await clocked();
    await seedReported(rig, 'c1');
    at(4000);
    await rig.state.changeByPerson('c1', {
      type: 'chat.delete_request',
      chatId: 'c1',
      deleted: true,
    });
    expect(rig.get('c1')).toMatchObject({ status: 'deleted', deletedAt: 4000 });
    at(5000);
    await rig.observe(state('c1', 'deleted', 3));
    expect(rig.get('c1')?.deletedAt).toBe(4000);
    await rig.state.changeByPerson('c1', {
      type: 'chat.delete_request',
      chatId: 'c1',
      deleted: false,
    });
    expect(rig.get('c1')?.deletedAt).toBeUndefined();
  });

  it('reach surfaces on the chat’s state', async () => {
    const { rig, at } = await clocked();
    await seedReported(rig, 'c1');
    at(7);
    await rig.observe(state('c1', 'archived'));
    expect(rig.state.stateEventFor('c1')).toMatchObject({ archivedAt: 7 });
  });

  it('are carried through the merge of an unrelated update', async () => {
    const { rig, at } = await clocked();
    await seedReported(rig, 'c1');
    at(2000);
    await rig.observe(state('c1', 'archived'));
    await rig.observe({ ...state('c1', 'archived', 8), name: 'renamed' } as WireEvent);
    expect(rig.get('c1')).toMatchObject({ name: 'renamed', archivedAt: 2000 });
  });
});

const message = (chatId: string, seq: number, role: 'user' | 'assistant', content = `m${seq}`) =>
  ({ type: 'chat.message', chatId, seq, role, content }) as unknown as WireEvent;

describe('messageCount', () => {
  it('counts user and assistant messages as they commit, an edited one once', async () => {
    const { store } = await stateRig();
    expect(await store.records.messageCount('c1')).toBe(0);
    await store.records.append([message('c1', 0, 'user', 'first')]);
    expect(await store.records.messageCount('c1')).toBe(1);
    await store.records.append([message('c1', 1, 'assistant'), message('c1', 1, 'assistant')]);
    await store.records.append([
      { type: 'chat.turn_started', chatId: 'c1', turnId: 't', seq: 2 } as unknown as WireEvent,
    ]);
    expect(await store.records.messageCount('c1')).toBe(2);
    await store.records.append([message('c1', 0, 'user', 'edited')]);
    expect(await store.records.messageCount('c1')).toBe(2);
  });

  it('is put on the chat’s row as host events are ingested', async () => {
    const rig = await stateRig();
    await seedReported(rig, 'c1');
    const ingest = new HostIngest({
      records: rig.store.records,
      chatState: rig.state,
      logger: log as never,
    });
    await ingest.record(message('c1', 0, 'user'));
    await ingest.record(message('c1', 1, 'assistant'));
    expect(rig.get('c1')?.messageCount).toBe(2);
    expect(rig.state.stateEventFor('c1')).toMatchObject({ messageCount: 2 });
  });

  it('is absent where the server holds no record, and a filter on it never matches', async () => {
    const rig = await stateRig();
    await seedChat(rig, 'bare');
    expect(rig.get('bare')?.messageCount).toBeUndefined();
    expect(await rig.list({ section: 'all', filters: { messages: { min: 0 } } })).toEqual([]);
  });
});
