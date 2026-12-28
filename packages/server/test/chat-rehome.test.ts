// spec/04 § Moving to another host — the one place a chat that keeps its id changes host.

import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { rehomeChat, type ChatRehomeDeps } from '../src/chat-rehome.js';
import { HostInbox } from '../src/host-inbox.js';

const silent = pino({ level: 'silent' });
const input = (chatId: string, localId: string): WireEvent =>
  ({ type: 'chat.input', chatId, message: localId, localId }) as WireEvent;

const BRANCH0 = {
  branchId: 'c1-b0',
  parentBranchId: null,
  forkFromSeq: null,
  label: 'main',
  createdAt: 1,
};
const BRANCH1 = {
  branchId: 'c1-b1',
  parentBranchId: 'c1-b0',
  forkFromSeq: 2,
  label: 'edit 1',
  createdAt: 2,
};

function world(highWater = 4) {
  const inbox = new HostInbox({ logger: silent });
  const log: string[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  rows.set('c1', {
    chatId: 'c1',
    hostId: 'A',
    folder: '/a',
    activeBranchId: 'c1-b0',
    branches: [BRANCH0],
  });
  let highWaterNow = highWater;
  let n = 0;
  const deps: ChatRehomeDeps = {
    chatState: {
      open: async (id) => rows.get(id) as never,
      rehome: async (id, hostId, folder) => {
        log.push(`row:${hostId}`);
        rows.set(id, { ...rows.get(id), chatId: id, hostId, folder });
        return { type: 'chat.state', chatId: id } as ChatStateEvent;
      },
    },
    records: {
      nextSeq: async () => {
        log.push(`highWater:${rows.get('c1')?.hostId}`);
        return highWaterNow + 1;
      },
    },
    ingest: {
      drained: async () => {
        log.push('drained');
      },
    },
    hostLink: {
      sendTo: (hostId, surface, event) => {
        inbox.append(hostId, surface, event);
        return true;
      },
      moveOwed: (from, to, chatId, placeholder) =>
        void inbox.moveChat(from, to, chatId, placeholder),
    },
    broadcast: () => log.push('broadcast'),
    idGenerator: () => `id${++n}`,
  };
  const types = (host: string): string[] => inbox.pending(host).map((e) => e.event.type);
  return { deps, inbox, log, rows, types, setHighWater: (h: number) => (highWaterNow = h) };
}

describe('rehomeChat', () => {
  it('switches the row, lets what was on its way land, then reads where the new host numbers from', async () => {
    const w = world(4);
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b' });
    expect(w.log.slice(0, 4)).toEqual(['row:B', 'broadcast', 'drained', 'highWater:B']);
    expect(w.inbox.pending('B')[0]?.event).toMatchObject({
      type: 'chat.moved',
      chatId: 'c1',
      toHostId: 'B',
      nextSeq: 5,
      folder: '/b',
    });
  });

  it('carries the branch list and the active branch, a non-root one included', async () => {
    const w = world();
    w.rows.set('c1', {
      ...w.rows.get('c1'),
      activeBranchId: 'c1-b1',
      branches: [BRANCH0, BRANCH1],
    });
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b' });
    const track = { activeBranchId: 'c1-b1', branches: [BRANCH0, BRANCH1] };
    expect(w.inbox.pending('B')[0]?.event).toMatchObject({ type: 'chat.moved', track });
    expect(w.inbox.pending('A')[0]?.event).toMatchObject({ type: 'chat.moved', track });
  });

  it('carries the chat’s switched-off tools to another host, and leaves the host it stays on its own', async () => {
    const w = world();
    w.rows.set('c1', { ...w.rows.get('c1'), disabledTools: ['Bash'] });
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'A', folder: '/other' });
    expect(w.inbox.pending('A')[0]?.event).not.toHaveProperty('disabledTools');
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b' });
    expect(w.inbox.pending('B')[0]?.event).toMatchObject({ disabledTools: ['Bash'] });
  });

  it('says nothing of branches for a chat with no row yet', async () => {
    const w = world();
    await rehomeChat(w.deps, { chatId: 'new', toHostId: 'B' });
    expect(w.inbox.pending('B')[0]?.event).not.toHaveProperty('track');
  });

  it('tells the old and the new host with two targeted messages', async () => {
    const w = world();
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b', message: 'carry on' });
    expect(w.types('A')).toEqual(['chat.moved']);
    expect(w.types('B')).toEqual(['chat.moved', 'chat.input']);
    expect(w.inbox.pending('B')[1]?.event).toMatchObject({ message: 'carry on', localId: 'id1' });
  });

  it('sends the draft after what the old host was still owed, which goes to the new host', async () => {
    const w = world();
    w.inbox.append('A', 's', input('c1', 'held1'));
    w.inbox.append('A', 's', input('other', 'unrelated'));
    w.inbox.append('A', 's', input('c1', 'held2'));
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b', message: 'draft' });
    expect(
      w.inbox.pending('B').map((e) => (e.event as { localId?: string }).localId ?? e.event.type),
    ).toEqual(['chat.moved', 'held1', 'held2', 'id1']);
    // The old host, if it wakes, applies none of the held messages and still leaves.
    expect(w.inbox.pending('A').map((e) => e.event.type)).toEqual([
      'chat.moved',
      'chat.input',
      'chat.moved',
      'chat.moved',
    ]);
    expect(w.inbox.pending('A')[1]?.event).toMatchObject({ localId: 'unrelated' });
  });

  it('moves A to B and back to A, numbering on from where the log stands', async () => {
    const w = world(4);
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'B', folder: '/b' });
    w.setHighWater(9);
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'A', folder: '/a' });
    expect(w.inbox.pending('A').map((e) => e.event)).toMatchObject([
      { type: 'chat.moved', toHostId: 'B', nextSeq: 5 },
      { type: 'chat.moved', toHostId: 'A', nextSeq: 10 },
    ]);
    expect(w.inbox.pending('B').map((e) => e.event)).toMatchObject([
      { type: 'chat.moved', toHostId: 'B', nextSeq: 5 },
      { type: 'chat.moved', toHostId: 'A', nextSeq: 10 },
    ]);
  });

  it('changes the folder on the same host with one chat.moved to it, and no leave', async () => {
    const w = world();
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'A', folder: '/other' });
    expect(w.types('A')).toEqual(['chat.moved']);
    expect(w.inbox.pending('A')[0]?.event).toMatchObject({
      toHostId: 'A',
      folder: '/other',
      nextSeq: 5,
    });
    expect(w.rows.get('c1')?.folder).toBe('/other');
  });

  it('does nothing for a move that is already done', async () => {
    const w = world();
    await rehomeChat(w.deps, { chatId: 'c1', toHostId: 'A', folder: '/a' });
    expect(w.log).toEqual([]);
  });

  it('tells only the first host of a chat with no row, where to start', async () => {
    const w = world(-1);
    await rehomeChat(w.deps, { chatId: 'thread_manager', toHostId: 'A' });
    expect(w.log).toEqual(['drained', 'highWater:A']);
    expect(w.types('A')).toEqual(['chat.moved']);
    expect(w.inbox.pending('A')[0]?.event).toMatchObject({ toHostId: 'A', nextSeq: 0 });
  });
});
