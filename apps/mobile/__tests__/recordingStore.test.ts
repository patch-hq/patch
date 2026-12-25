// The phone's recordings on its files: what is appended is what is read back, in order, and it is
// found again by account.

import { describe, it, expect } from 'vitest';
import { recordingStore } from '../src/lib/recordingStore';
import { useUiStore } from '../src/stores/uiStore';
import * as FS from 'expo-file-system/legacy';

const stub = FS as unknown as {
  __tearNextWrite(): void;
  __setFile(uri: string, text: string): void;
};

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

  it('a kill while its facts are being changed leaves the old facts whole, not torn', async () => {
    await recordingStore.create(meta('r4', 'a1'));
    stub.__tearNextWrite();
    await expect(recordingStore.patch('r4', { sendAfter: true })).rejects.toThrow('killed');
    const [again] = (await recordingStore.list('a1')).filter((m) => m.id === 'r4');
    expect(again?.sendAfter).toBe(false);
    await recordingStore.remove('r4');
  });

  it('one recording whose facts cannot be read is said, keeps its audio and hides none of the others', async () => {
    await recordingStore.create(meta('r5', 'a1'));
    await recordingStore.create(meta('r6', 'a1'));
    await recordingStore.append('r5', Int16Array.from([1, 2]));
    stub.__setFile(`${FS.documentDirectory}recordings/r5.json`, '{"id":"r5","acc');
    useUiStore.setState({ errors: [] });
    expect((await recordingStore.list('a1')).map((m) => m.id)).not.toContain('r5');
    expect((await recordingStore.list('a1')).map((m) => m.id)).toContain('r6');
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect([...(await recordingStore.read('r5'))]).toEqual([1, 2]);
    await recordingStore.list('a1');
    expect(useUiStore.getState().errors).toHaveLength(1);
    await recordingStore.remove('r6');
  });
});
