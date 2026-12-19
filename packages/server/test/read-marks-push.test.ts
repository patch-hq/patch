// Read-mark push (spec/05 § Chat status — Server): a read on one surface wakes the
// other phones with one data push, never the surface that made it, and a change
// the server made itself sends none.

import { describe, expect, it } from 'vitest';
import { startReadMarkPush } from '../src/read-marks-push.js';
import { ReadMarkStore } from '../src/read-marks.js';

function rig() {
  const seqs: Record<string, number> = { a: 5, b: 6 };
  const store = new ReadMarkStore({
    logger: { warn: () => {}, error: () => {} },
    onUnreadable: () => {},
  });
  const sent: { tokens: string[]; data: Record<string, string> }[] = [];
  startReadMarkPush({
    readMarks: store,
    phones: () => [
      { surfaceId: 'phone', token: 'tok-phone' },
      { surfaceId: 'tablet', token: 'tok-tablet' },
    ],
    sendData: async (tokens, data) => {
      sent.push({ tokens, data });
      return { failed: [] };
    },
    logger: { info: () => {}, error: () => {} },
  });
  const rows = (ids: string[]) => ids.map((chatId) => ({ chatId, lastMessageSeq: seqs[chatId] }));
  return { store, sent, rows };
}

describe('read-mark push', () => {
  it('wakes the phones that did not make the change, with the chat and its mark', () => {
    const { store, sent, rows } = rig();
    store.markRead(rows(['a']), 'phone');
    expect(sent).toEqual([
      {
        tokens: ['tok-tablet'],
        data: { kind: 'chat_read', chatId: 'a', readSeq: '5', count: '1' },
      },
    ]);
  });

  it('is one push for a bulk change', () => {
    const { store, sent, rows } = rig();
    store.markRead(rows(['a', 'b']), 'desk');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.tokens).toEqual(['tok-phone', 'tok-tablet']);
    expect(sent[0]!.data).toMatchObject({ chatId: 'a', count: '2' });
  });

  it('sends nothing for a change the server made itself', () => {
    const { store, sent, rows } = rig();
    store.markRead(rows(['a']));
    expect(sent).toEqual([]);
  });
});
