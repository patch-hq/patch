// forkPoint on the database against the old in-memory store, for every entry, kind, model and track.

import type { WireEvent } from '@patch/wire';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { ChatLogStore } from '../../src/chat-log-store.js';
import { openStore } from './fixture.js';

const ref = (n: number) => ({ nativeRef: { id: `n${n}`, sessionId: `s${n}` } });
const user = (chatId: string, seq: number, extra = {}) =>
  ({ type: 'chat.message', chatId, role: 'user', content: `u${seq}`, seq, ...extra }) as WireEvent;
const answer = (chatId: string, seq: number, extra = {}) =>
  ({
    type: 'chat.message',
    chatId,
    role: 'assistant',
    content: `a${seq}`,
    seq,
    ...extra,
  }) as WireEvent;
const call = (chatId: string, seq: number, extra = {}) =>
  ({
    type: 'chat.tool_call',
    chatId,
    callId: `k${seq}`,
    seq,
    name: 't',
    args: {},
    ...extra,
  }) as WireEvent;
const result = (chatId: string, seq: number, extra = {}) =>
  ({
    type: 'chat.tool_result',
    chatId,
    callId: `k${seq - 1}`,
    seq,
    result: 'ok',
    ...extra,
  }) as WireEvent;

const chats: Record<string, WireEvent[]> = {
  a: [
    user('a', 0),
    answer('a', 1, ref(1)),
    call('a', 2),
    result('a', 3),
    user('a', 4, ref(4)),
    answer('a', 5, ref(5)),
    { ...user('a', 6), branchId: 'edit' } as WireEvent,
    { ...answer('a', 7, ref(7)), branchId: 'edit' } as WireEvent,
    { ...user('a', 8), branchId: 'edit' } as WireEvent,
  ],
  b: [user('b', 0), user('b', 1)],
  c: [user('c', 0), answer('c', 1), call('c', 2), user('c', 3)],
  d: [],
};
const branches = [
  { branchId: 'main', parentBranchId: null, forkFromSeq: null },
  { branchId: 'edit', parentBranchId: 'main', forkFromSeq: 6 },
  { branchId: 'side', parentBranchId: 'main', forkFromSeq: 5, sideThread: true as const },
];

describe('RecordStore.forkPoint', () => {
  it('agrees with the old store everywhere', async () => {
    const old = new ChatLogStore({ logger: pino({ level: 'silent' }) });
    const { store } = await openStore();
    for (const events of Object.values(chats)) {
      for (const e of events) old.commit(e);
      await store.append(events);
    }
    let asked = 0;
    for (const chatId of Object.keys(chats)) {
      for (const track of [undefined, ...(chatId === 'a' ? ['main', 'edit', 'side'] : [])]) {
        for (const kind of ['edit', 'side'] as const) {
          for (const model of [null, 'gpt-5', 'claude-opus-4']) {
            for (let seq = -1; seq <= 10; seq++) {
              const t = track ? { branches, branchId: track } : undefined;
              const want = old.forkPoint(chatId, t, seq, kind, model);
              const got = await store.forkPoint(chatId, t, seq, kind, model);
              expect(got, `${chatId} ${track} ${kind} ${model} @${seq}`).toEqual(want);
              asked += 1;
            }
          }
        }
      }
    }
    expect(asked).toBeGreaterThan(500);
  }, 120_000);

  it('finds the nearest id across many entries without ids, and across ids on other branches', async () => {
    const { store } = await openStore();
    const events: WireEvent[] = [answer('z', 0, ref(0))];
    for (let seq = 1; seq < 130; seq++)
      events.push({ ...answer('z', seq, ref(seq)), branchId: 'other' } as WireEvent);
    events.push(user('z', 130));
    await store.append(events);
    const t = {
      branches: [
        { branchId: 'main', parentBranchId: null, forkFromSeq: null },
        { branchId: 'other', parentBranchId: 'main', forkFromSeq: 1 },
      ],
      branchId: 'main',
    };
    expect(await store.forkPoint('z', t, 130, 'edit', null)).toEqual({
      throughNativeId: 'n0',
      fromSessionId: 's0',
    });
  });
});
