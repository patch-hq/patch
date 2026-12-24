import { describe, expect, it } from 'vitest';
import type { ChatSummaryRow } from '@patch/wire';
import { drawnRow, rowFromServer } from '../src/lib/chatRows.js';
import { mergeSnapshotRow } from '../src/chat/rows.js';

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

  it('carries the screen session, so a fresh load shows who has the computer', () => {
    const screen = { driver: 'agent' as const, since: 1, action: 'Clicking' };
    expect(rowFromServer({ ...base, screen }).screen).toEqual(screen);
    expect(rowFromServer({ ...base, screen: null }).screen).toBeNull();
    expect('screen' in rowFromServer(base)).toBe(false);
  });

  it('carries the questions the chat has open, so a fresh load shows them', () => {
    const decisions = [{ id: 'd1', kind: 'yesno', title: 'Nuts OK?', createdAt: 2 }];
    const asked = { ...base, decisions } as unknown as ChatSummaryRow;
    expect(drawnRow(asked).decisions).toEqual(decisions);
    // A list older than what the row last heard does not bring a settled one back.
    const settled = { ...drawnRow(base), decisions: [], lastUpdated: 5 };
    expect(mergeSnapshotRow(settled, rowFromServer(asked)).decisions).toEqual([]);
  });

  it('carries the open cards, so a reload still shows what the chat asks', () => {
    const decisions = [{ id: 'd1', kind: 'todo' as const, title: 'Needs you', createdAt: 1 }];
    expect(drawnRow({ ...base, decisions }).decisions).toEqual(decisions);
  });

  it('draws a full row', () => {
    expect(drawnRow(base).chatId).toBe('c1');
  });
});
