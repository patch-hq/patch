import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECORD_WRITE } from '../../src/record-apply.js';
import { BLOB_THRESHOLD_BYTES, toRow, type Row } from '../../src/record-rows.js';
import { dir, message, openStore } from './fixture.js';

const turn = (type: string, turnId: string, seq: number, at: number, extra = {}) =>
  ({ type, chatId: 'c', turnId, seq, at, ...extra }) as never;
const call = (seq: number, callId: string, extra = {}) =>
  ({ type: 'chat.tool_call', chatId: 'c', callId, seq, name: 't', args: {}, ...extra }) as never;

describe('RecordStore.append', () => {
  it('says new, duplicate, updated and conflict, and acknowledges through the highest seq', async () => {
    const { store } = await openStore();
    expect((await store.append([message('c', 0), message('c', 1)])).outcomes).toEqual([
      'new',
      'new',
    ]);
    const again = await store.append([
      message('c', 1),
      message('c', 0, { content: 'edited' }),
      call(1, 'k'),
      message('d', 7),
    ]);
    expect(again.outcomes).toEqual(['duplicate', 'updated', 'conflict', 'new']);
    expect(again.acks).toEqual([
      { chatId: 'c', throughSeq: 1 },
      { chatId: 'd', throughSeq: 7 },
    ]);
    const { entries } = await store.page('c', { tail: true, limit: 10 } as never);
    expect(entries.map((e) => (e as { content?: string }).content)).toEqual(['edited', 'm1']);
  });

  it('ignores what is not history, and keeps a provider id and branch a resend leaves out', async () => {
    const { store } = await openStore();
    const first = message('c', 0, { nativeRef: { id: 'n', sessionId: 's' }, branchId: 'b' });
    expect(
      (await store.append([first, { type: 'chat.delta', chatId: 'c' } as never])).outcomes,
    ).toEqual(['new', 'ignored']);
    expect((await store.append([message('c', 0)])).outcomes).toEqual(['duplicate']);
    expect(await store.nativeRef('c', 0)).toEqual({ id: 'n', sessionId: 's' });
    const [entry] = (await store.page('c', { limit: 5 })).entries;
    expect(entry).toMatchObject({ branchable: true });
    expect(entry).not.toHaveProperty('nativeRef');
  });

  it('adds a provider id to an entry held without one, as a duplicate', async () => {
    const { store } = await openStore();
    await store.append([message('c', 0)]);
    const out = await store.append([message('c', 0, { nativeRef: { id: 'n', sessionId: 's' } })]);
    expect(out.outcomes).toEqual(['duplicate']);
    expect(await store.nativeRef('c', 0)).toEqual({ id: 'n', sessionId: 's' });
  });

  it('stores a big tool result once, as a reference, before the event names it', async () => {
    const { store } = await openStore();
    const result = 'y'.repeat(BLOB_THRESHOLD_BYTES);
    await store.append([
      call(0, 'k'),
      { type: 'chat.tool_result', chatId: 'c', callId: 'k', seq: 1, result } as never,
    ]);
    const [, entry] = (await store.page('c', { limit: 5 })).entries as unknown as Array<{
      result: { $blob: string };
    }>;
    const sha = entry!.result.$blob;
    expect(readFileSync(join(dir.file('blobs'), sha.slice(0, 2), sha.slice(2)), 'utf8')).toBe(
      JSON.stringify(result),
    );
  });

  it('rejects, and keeps nothing, when the write fails', async () => {
    const { store } = await openStore();
    const bad = message('c', 0, { content: 1n });
    await expect(store.append([message('c', 1), bad])).rejects.toThrow();
    expect((await store.page('c', { limit: 5 })).entries).toEqual([]);
  });
});

describe('RecordStore.page', () => {
  const fill = async (n: number) => {
    const made = await openStore();
    await made.store.append(Array.from({ length: n }, (_, i) => message('c', i)));
    return made.store;
  };
  const seqs = (p: { entries: unknown[] }) => p.entries.map((e) => (e as { seq: number }).seq);

  it('pages forwards, backwards and from the tail, saying whether more remain', async () => {
    const store = await fill(10);
    const tail = await store.page('c', { limit: 4 });
    expect([seqs(tail), tail.more, tail.through]).toEqual([[6, 7, 8, 9], true, 9]);
    const before = await store.page('c', { before: 6, limit: 4 });
    expect([seqs(before), before.more]).toEqual([[2, 3, 4, 5], true]);
    expect(await store.page('c', { before: 2, limit: 4 })).toMatchObject({ more: false });
    const after = await store.page('c', { after: 7, limit: 4 });
    expect([seqs(after), after.more]).toEqual([[8, 9], false]);
    expect(await store.page('c', { after: 9, limit: 4 })).toMatchObject({
      entries: [],
      more: false,
    });
  });

  it("counts a host's reach in the high-water mark only for a chat that holds events", async () => {
    const store = await fill(3);
    const live = { type: 'chat.tool_run_summary', chatId: 'c', callIds: ['a'], live: true };
    await store.append([
      { ...live, seq: 9 } as never,
      { ...live, chatId: 'empty', seq: 9 } as never,
    ]);
    expect((await store.facts('c')).highWater).toBe(9);
    expect((await store.facts('empty')).highWater).toBe(-1);
    await store.append([{ ...live, seq: 5 } as never]);
    expect((await store.facts('c')).highWater).toBe(9);
  });

  it('lays out one track: the branches in its lineage, up to where each forked', async () => {
    const { store } = await openStore();
    const on = (seq: number, branchId?: string) => message('c', seq, branchId ? { branchId } : {});
    await store.append([
      on(0),
      on(1),
      on(2, 'main'),
      on(3),
      on(4, 'edit'),
      on(5, 'edit'),
      on(6, 'other'),
    ]);
    const branches = [
      { branchId: 'main', parentBranchId: null, forkFromSeq: null },
      { branchId: 'edit', parentBranchId: 'main', forkFromSeq: 4 },
    ];
    const seqsOf = async (branchId: string) =>
      seqs(await store.page('c', { limit: 20, track: { branches, branchId } }));
    expect(await seqsOf('edit')).toEqual([0, 1, 2, 3, 4, 5]);
    expect(await seqsOf('main')).toEqual([0, 1, 2, 3]);
    expect(seqs(await store.page('c', { limit: 20 }))).toHaveLength(7);
  });

  it('places an answered question before the entry at its seq, and not an unanswered one', async () => {
    const { store } = await openStore();
    const ask = (requestId: string, seq: number) =>
      ({
        type: 'chat.permission_request',
        chatId: 'c',
        requestId,
        seq,
        branchId: 'main',
        request: { tool: 'AskUserQuestion' },
      }) as never;
    const answer = (requestId: string) =>
      ({ type: 'chat.permission_response', chatId: 'c', requestId }) as never;
    await store.append([message('c', 0), message('c', 2), message('c', 4)]);
    await store.append([ask('a', 2), ask('b', 3), answer('a')]);
    const types = async (at: Parameters<typeof store.page>[1]) =>
      (await store.page('c', at)).entries.map(
        (e) => `${e.type}:${(e as { seq?: number }).seq ?? ''}`,
      );
    expect(await types({ limit: 10 })).toEqual([
      'chat.message:0',
      'chat.permission_request:2',
      'chat.permission_response:',
      'chat.message:2',
      'chat.message:4',
    ]);
    expect(
      (await store.openRequests('c')).map((r) => (r as { requestId: string }).requestId),
    ).toEqual(['b']);
    await store.append([answer('b')]);
    expect(await store.openRequests('c')).toEqual([]);
    // A page ending before the question's entry leaves it for the next one.
    expect(await types({ before: 2, limit: 10 })).toEqual(['chat.message:0']);
  });

  it('places a question on the branch it names', async () => {
    const { store } = await openStore();
    const ask = {
      type: 'chat.permission_request',
      chatId: 'c',
      requestId: 'q',
      seq: 2,
      branchId: 'edit',
      request: { tool: 'AskUserQuestion' },
    };
    await store.append([message('c', 0), message('c', 1, { branchId: 'edit' }), ask as never]);
    await store.append([
      { type: 'chat.permission_response', chatId: 'c', requestId: 'q' } as never,
    ]);
    const branches = [
      { branchId: 'main', parentBranchId: null, forkFromSeq: null },
      { branchId: 'edit', parentBranchId: 'main', forkFromSeq: 1 },
    ];
    const kinds = async (branchId: string) =>
      (await store.page('c', { limit: 10, track: { branches, branchId } })).entries.map(
        (e) => e.type,
      );
    expect(await kinds('edit')).toContain('chat.permission_request');
    expect(await kinds('main')).not.toContain('chat.permission_request');
  });

  it('reports the turns a person ended inside the page, on the track asked for', async () => {
    const { store } = await openStore();
    await store.append([
      message('c', 0),
      message('c', 1),
      message('c', 2),
      turn('chat.turn_started', 't1', 0, 10),
      turn('chat.turn_ended', 't1', 1, 20, { outcome: 'stopped', stoppedBy: 'user' }),
      turn('chat.turn_started', 't2', 2, 30),
      turn('chat.turn_ended', 't2', 2, 40, { outcome: 'completed' }),
    ]);
    const page = await store.page('c', { limit: 10 });
    expect(page.turnEnds).toEqual([{ turnId: 't1', cause: 'stopped', stoppedBy: 'user', seq: 1 }]);
    expect((await store.page('c', { after: 1, limit: 10 })).turnEnds).toEqual([]);
  });
});

describe('RecordStore reads', () => {
  it('answers latest by type, oldest first, from the end of a long chat', async () => {
    const { store } = await openStore();
    await store.append([
      ...Array.from({ length: 30 }, (_, i) => message('c', i * 2)),
      call(1, 'a'),
      call(3, 'b'),
    ]);
    const got = await store.latest('c', { types: ['chat.tool_call'], limit: 5 });
    expect(got.map((e) => (e as { callId: string }).callId)).toEqual(['a', 'b']);
    const both = await store.latest('c', { types: ['chat.tool_call', 'chat.message'], limit: 3 });
    expect(both.map((e) => (e as { seq: number }).seq)).toEqual([54, 56, 58]);
  });

  it('keeps turns, their count and the open one, and pages them in the order they began', async () => {
    const { store } = await openStore();
    await store.append([
      turn('chat.turn_ended', 't0', 4, 5, { outcome: 'completed' }),
      turn('chat.turn_started', 't1', 5, 10),
      turn('chat.turn_started', 't2', 8, 20),
      turn('chat.turn_ended', 't2', 9, 30, { outcome: 'completed' }),
      turn('chat.turn_started', 't0', 1, 1),
    ]);
    const facts = await store.facts('c');
    expect(facts).toMatchObject({ turnCount: 3, openTurn: { turnId: 't1' } });
    const first = await store.turns('c', { limit: 2 });
    expect(first.turns.map((t) => (t as { turnId: string }).turnId)).toEqual(['t0', 't1']);
    const rest = await store.turns('c', { after: first.next!, limit: 2 });
    expect([rest.turns.length, rest.next]).toEqual([1, null]);
    expect((await store.append([turn('chat.turn_started', 't2', 8, 20)])).outcomes).toEqual([
      'duplicate',
    ]);
  });

  it("keeps a subagent's parent", async () => {
    const { store } = await openStore();
    expect((await store.facts('c')).parent).toBeNull();
    await store.noteParent('c', 'p');
    expect((await store.facts('c')).parent).toBe('p');
  });

  it("lists user messages in a range, a page at a time, marking the host's own turns", async () => {
    const { store } = await openStore();
    const user = (chatId: string, seq: number, at: number, extra = {}) =>
      message(chatId, seq, { role: 'user', createdAt: at, content: `u${at}`, ...extra });
    await store.append([
      user('a', 0, 10),
      user('a', 1, 20, { jobTrigger: true }),
      user('b', 0, 15),
      user('b', 1, 40),
      message('a', 2, { createdAt: 25 }),
    ]);
    const all = await store.userMessages({ since: 10, until: 30, limit: 10 });
    expect(all.rows.map((r) => [r.chatId, r.ts, r.kind])).toEqual([
      ['a', 10, undefined],
      ['b', 15, undefined],
      ['a', 20, 'job'],
    ]);
    const first = await store.userMessages({ since: 0, until: 100, limit: 2 });
    const rest = await store.userMessages({ since: 0, until: 100, limit: 2, after: first.next! });
    expect([...first.rows, ...rest.rows].map((r) => r.ts)).toEqual([10, 15, 20, 40]);
    expect(rest.next).toBeNull();
  });

  it('leaves out a message with no timestamp', async () => {
    const { store } = await openStore();
    await store.append([
      message('c', 0, { role: 'user', createdAt: undefined }),
      message('c', 1, { role: 'user', createdAt: 5 }),
    ]);
    expect(
      (await store.userMessages({ since: 0, until: 100, limit: 10 })).rows.map((r) => r.ts),
    ).toEqual([5]);
  });
});

describe("replaying a chat's jsonl lines", () => {
  const lines: Array<Record<string, unknown>> = [
    { ...(message('c', 0, { role: 'user', nativeRef: { id: 'n', sessionId: 's' } }) as object) },
    { turn: turn('chat.turn_started', 't', 0, 1) },
    { ...(message('c', 1) as object), branchId: 'b' },
    { turn: turn('chat.turn_ended', 't', 1, 2, { outcome: 'stopped', stoppedBy: 'user' }) },
    {
      question: {
        type: 'chat.permission_request',
        chatId: 'c',
        requestId: 'r',
        seq: 1,
        request: { tool: 'AskUserQuestion' },
      },
      branchId: 'main',
    },
    { answer: { type: 'chat.permission_response', chatId: 'c', requestId: 'r' } },
    { reach: 5 },
    { parent: 'p' },
    { torn: 'a line that is not a record' },
  ];

  it('is idempotent: a second pass over the same lines changes nothing', async () => {
    const { db, store } = await openStore();
    const rows = lines.map((l) => toRow(l, 'c')).filter((r): r is Row => r !== null);
    const first = await db.write(RECORD_WRITE.apply, { rows, blobDir: dir.file('blobs') });
    expect(first.outcomes).toEqual(['new', 'new', 'new', 'new', 'new', 'updated', 'new', 'new']);
    const second = await db.write(RECORD_WRITE.apply, { rows, blobDir: dir.file('blobs') });
    // A reach already held is no news, so it is ignored rather than called a duplicate.
    expect(second.outcomes.filter((o) => o !== 'duplicate')).toEqual(['ignored']);
    expect(await store.facts('c')).toMatchObject({
      highWater: 5,
      parent: 'p',
      turnCount: 1,
      openTurn: null,
    });
    const page = await store.page('c', { limit: 10 });
    expect(page.entries).toHaveLength(4);
    expect(page.turnEnds).toEqual([{ turnId: 't', cause: 'stopped', stoppedBy: 'user', seq: 1 }]);
  });

  it('reads the tail of a long chat the way it reads a short one', async () => {
    const { db, store } = await openStore();
    const rows = Array.from({ length: 5000 }, (_, i) => toRow(message('big', i) as never, 'big')!);
    await db.write(RECORD_WRITE.apply, { rows, blobDir: dir.file('blobs') });
    const page = await store.page('big', { limit: 50 });
    expect([page.entries.length, page.more, page.through]).toEqual([50, true, 4999]);
    expect((await store.since('big', 4990, 50)).entries).toHaveLength(9);
  });
});

describe('the live tail', () => {
  it('answers a catch-up from memory above its floor and from the database below it', async () => {
    const { store } = await openStore();
    await store.append(Array.from({ length: 5 }, (_, i) => message('c', i)));
    store.release('c');
    await store.append([message('c', 5), message('c', 6)]);
    expect(store.tail.since('c', 4, 10)!.entries.map((e) => e.seq)).toEqual([5, 6]);
    expect(store.tail.since('c', 3, 10)).toBeNull();
    expect((await store.since('c', 3, 10)).entries.map((e) => (e as { seq: number }).seq)).toEqual([
      4, 5, 6,
    ]);
    expect(await store.since('c', 5, 1)).toMatchObject({ more: false });
  });

  it('holds at most its bound per chat and per number of chats, and raises the floor as events leave', async () => {
    const { LiveTail } = await import('../../src/live-tail.js');
    const tail = new LiveTail(3, 2);
    tail.record(
      'a',
      -1,
      [1, 2, 3, 4, 5].map((seq) => ({ seq })),
    );
    expect(tail.since('a', 2, 10)!.entries.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(tail.since('a', 1, 10)).toBeNull();
    tail.record('a', -1, [{ seq: 4, x: 1 }]);
    expect(tail.since('a', 3, 10)!.entries).toEqual([{ seq: 4, x: 1 }, { seq: 5 }]);
    tail.record('b', -1, [{ seq: 1 }]);
    tail.record('c', -1, [{ seq: 1 }]);
    expect(tail.since('a', 5, 1)).toBeNull();
    expect(tail.since('c', 0, 1)!.more).toBe(false);
    tail.release('c');
    expect(tail.since('c', 0, 1)).toBeNull();
  });
});
