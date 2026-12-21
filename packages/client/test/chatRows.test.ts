import { describe, expect, it } from 'vitest';
import type { ChatSummaryRow } from '@patch/wire';
import { drawnRow, rowFromServer } from '../src/lib/chatRows.js';

const base = {
  chatId: 'c1',
  name: 'n',
  preview: null,
  hostId: 'h',
  permissionMode: 'auto',
  folder: '/p',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 1,
  jobId: null,
} as unknown as ChatSummaryRow;

describe('rowFromServer', () => {
  it('leaves out what the server did not send', () => {
    const row = rowFromServer(base);
    for (const k of ['createdAt', 'chatStatus', 'snoozeRecords', 'snoozeShown', 'runningSince']) {
      expect(k in row).toBe(false);
    }
    expect(row.disabled).toBe(false);
  });

  it('carries what it did send', () => {
    const full = {
      ...base,
      createdAt: 1,
      chatStatus: { state: 'running', since: 0 },
      snoozeRecords: [],
      snoozeShown: true,
      runningSince: 3,
      statusItems: [],
      lastMessagePreview: 'hi',
      lastSeq: 4,
      disabled: true,
    } as unknown as ChatSummaryRow;
    expect(rowFromServer(full)).toMatchObject({
      createdAt: 1,
      snoozeShown: true,
      runningSince: 3,
      lastSeq: 4,
      lastMessagePreview: 'hi',
      disabled: true,
    });
  });

  it('draws a full row', () => {
    expect(drawnRow(base).chatId).toBe('c1');
  });
});
