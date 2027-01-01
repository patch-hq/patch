import { describe, expect, it } from 'vitest';
import { BLOB_THRESHOLD_BYTES } from '../../src/record-rows.js';
import { message, openStore } from './fixture.js';

const question = (requestId: string, seq: number) =>
  ({
    type: 'chat.permission_request',
    chatId: 'c',
    requestId,
    seq,
    branchId: 'main',
    request: { tool: 'AskUserQuestion', input: {} },
  }) as never;
const answer = (requestId: string) =>
  ({ type: 'chat.permission_response', chatId: 'c', requestId, approve: true }) as never;
const turn = (type: string, turnId: string, seq: number) =>
  ({
    type,
    chatId: 'c',
    turnId,
    seq,
    at: seq,
    ...(type === 'chat.turn_ended' ? { outcome: 'completed' } : {}),
  }) as never;

describe('the reads the server answers surfaces and agents from', () => {
  it('lists the questions with no answer yet, and drops one when it is answered', async () => {
    const { store } = await openStore();
    await store.append([question('a', 1), question('b', 2)]);
    expect(
      (await store.openRequests('c')).map((r) => (r as { requestId: string }).requestId),
    ).toEqual(['a', 'b']);
    await store.append([answer('a')]);
    expect(
      (await store.openRequests('c')).map((r) => (r as { requestId: string }).requestId),
    ).toEqual(['b']);
  });

  it('finds the turn a message belongs to from the end, not from the start', async () => {
    const { store } = await openStore();
    await store.append([
      turn('chat.turn_started', 't0', 0),
      turn('chat.turn_ended', 't0', 4),
      turn('chat.turn_started', 't1', 5),
      turn('chat.turn_ended', 't1', 9),
      turn('chat.turn_started', 't2', 10),
    ]);
    expect(await store.turnFrom('c', 6)).toMatchObject({ turnId: 't1' });
    expect(await store.turnFrom('c', 4)).toMatchObject({ turnId: 't0' });
    expect(await store.turnFrom('c', 10)).toMatchObject({ turnId: 't2' });
    expect(await store.turnFrom('c', 11)).toMatchObject({ turnId: 't2' });
    expect((await store.turnFrom('none', 0)) ?? null).toBeNull();
  });

  it('returns the last messages with text, oldest first, leaving out system lines', async () => {
    const { store } = await openStore();
    await store.append([
      message('c', 0, { role: 'user' }),
      message('c', 1, { role: 'system' }),
      message('c', 2),
      message('c', 3, { content: '' }),
      message('c', 4),
    ]);
    expect((await store.lastMessages('c', 2)).map((e) => e.seq)).toEqual([2, 4]);
    expect((await store.lastMessages('c', 10)).map((e) => e.seq)).toEqual([0, 2, 4]);
  });

  it('finds the last thing the agent said, however much was sent to it since, on the track asked for', async () => {
    const { store } = await openStore();
    expect(await store.lastReply('c')).toBeUndefined();
    await store.append([
      message('c', 0, { branchId: 'main' }),
      message('c', 1, { branchId: 'side' }),
      ...Array.from({ length: 30 }, (_, i) =>
        message('c', 2 + i, { role: 'user', branchId: 'main' }),
      ),
    ]);
    expect((await store.lastReply('c'))?.seq).toBe(1);
    const branches = [{ branchId: 'main', parentBranchId: null, forkFromSeq: null }];
    expect((await store.lastReply('c', { branches, branchId: 'main' }))?.seq).toBe(0);
  });

  it('serves a stored body to the chat it came from, and holds nothing for any other', async () => {
    const { store } = await openStore();
    const result = 'z'.repeat(BLOB_THRESHOLD_BYTES);
    await store.append([
      { type: 'chat.tool_result', chatId: 'c', callId: 'k', seq: 0, result } as never,
    ]);
    const [entry] = (await store.page('c', { limit: 1 })).entries as unknown as Array<{
      result: { $blob: string };
    }>;
    const sha = entry!.result.$blob;
    expect((await store.readBlob('c', sha))?.toString()).toBe(JSON.stringify(result));
    expect(await store.readBlob('other', sha)).toBeNull();
    expect(await store.readBlob('c', 'f'.repeat(64))).toBeNull();
  });

  it('ends a page that would pass the byte cap and says there is more, whichever way it reads', async () => {
    const { store } = await openStore();
    const text = (n: number) => 'x'.repeat(n);
    await store.append([0, 1, 2, 3, 4].map((seq) => message('c', seq, { content: text(1000) })));
    const seqs = (entries: unknown[]) => entries.map((e) => (e as { seq: number }).seq);
    const forward = await store.page('c', { after: -1, limit: 10, maxBytes: 2500 });
    expect(seqs(forward.entries)).toEqual([0, 1]);
    expect(forward.more).toBe(true);
    const backward = await store.page('c', { limit: 10, maxBytes: 2500 });
    expect(seqs(backward.entries)).toEqual([3, 4]);
    expect(backward.more).toBe(true);
    const earlier = await store.page('c', { before: 3, limit: 10, maxBytes: 2500 });
    expect(seqs(earlier.entries)).toEqual([1, 2]);
    expect(await store.page('c', { limit: 10 })).toMatchObject({ more: false });
  });

  it('a single entry bigger than the byte cap still makes a page, alone', async () => {
    const { store } = await openStore();
    await store.append([
      message('c', 0, { content: 'y'.repeat(5000) }),
      message('c', 1, { content: 'ok' }),
    ]);
    const page = await store.page('c', { after: -1, limit: 10, maxBytes: 100 });
    expect(page.entries).toHaveLength(1);
    expect(page.more).toBe(true);
    const next = await store.page('c', { after: 0, limit: 10, maxBytes: 100 });
    expect(next.entries).toHaveLength(1);
    expect(next.more).toBe(false);
  });

  it('says which chats a write added to or changed, once it is on the disk', async () => {
    const { store } = await openStore();
    const told: string[][] = [];
    store.onCommit((chatIds) => told.push(chatIds));
    await store.append([message('a', 0), message('b', 0), message('a', 1)]);
    await store.append([message('a', 0)]);
    await store.append([{ type: 'chat.delta', chatId: 'a' } as never]);
    expect(told).toEqual([['a', 'b']]);
  });
});
