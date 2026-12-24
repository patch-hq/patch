// The phone's recordings on its files: what is appended is what is read back, in order, and it is
// found again by account.

import { describe, it, expect } from 'vitest';
import { recordingStore } from '../src/lib/recordingStore';

const meta = (id: string, accountId: string) => ({
  id,
  accountId,
  startedAt: 1,
  target: { key: 'c1', draft: false, label: 'Chat' },
  sendAfter: false,
  landed: false,
});

describe('recordings on the phone’s files', () => {
  it('keeps what is appended, in order, and finds it again by account', async () => {
    await recordingStore.create(meta('r1', 'a1'));
    await recordingStore.create(meta('r2', 'a2'));
    await recordingStore.append('r1', Int16Array.from([1, 2, 3, -4]));
    await recordingStore.append('r1', Int16Array.from([5, 6, 7]));
    expect([...(await recordingStore.read('r1'))]).toEqual([1, 2, 3, -4, 5, 6, 7]);
    expect((await recordingStore.list('a1')).map((m) => m.id)).toEqual(['r1']);
  });

  it('changes its facts and removes it', async () => {
    await recordingStore.create(meta('r3', 'a1'));
    await recordingStore.patch('r3', { sendAfter: true });
    expect((await recordingStore.list('a1')).find((m) => m.id === 'r3')?.sendAfter).toBe(true);
    await recordingStore.remove('r3');
    expect((await recordingStore.list('a1')).find((m) => m.id === 'r3')).toBeUndefined();
  });
});
