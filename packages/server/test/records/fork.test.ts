// forkPoint on the database.

import type { WireEvent } from '@patch/wire';
import { describe, expect, it } from 'vitest';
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

describe('RecordStore.forkPoint', () => {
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
