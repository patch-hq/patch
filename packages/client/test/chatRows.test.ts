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
  disabled: false,
  snoozeRecords: [],
  runningSince: null,
  statusItems: [],
  jobId: null,
} as unknown as ChatSummaryRow;

describe('rowFromServer', () => {
  it('carries the chat a subagent reports to', () => {
    expect(rowFromServer({ ...base, subagentOf: 'parent' }).subagentOf).toBe('parent');
    expect('subagentOf' in rowFromServer(base)).toBe(false);
    expect(drawnRow({ ...base, subagentOf: 'parent' }).subagentOf).toBe('parent');
  });

  it('leaves out what the server did not send', () => {
    const row = rowFromServer(base);
    for (const k of ['createdAt', 'chatStatus', 'folderUntrusted', 'folderCanUntrust']) {
      expect(k in row).toBe(false);
    }
  });

  it('carries what it did send', () => {
    const full = {
      ...base,
      createdAt: 1,
      chatStatus: { state: 'running', since: 0 },
      snoozeRecords: [],
      runningSince: 3,
      statusItems: [],
      lastMessagePreview: 'hi',
      lastSeq: 4,
      disabled: true,
      folderUntrusted: true,
      folderCanUntrust: true,
    } as unknown as ChatSummaryRow;
    expect(rowFromServer(full)).toMatchObject({
      createdAt: 1,
      runningSince: 3,
      lastSeq: 4,
      lastMessagePreview: 'hi',
      disabled: true,
      folderUntrusted: true,
      folderCanUntrust: true,
    });
  });

  it('draws a full row', () => {
    expect(drawnRow(base).chatId).toBe('c1');
  });
});
