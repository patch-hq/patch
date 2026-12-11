// The folder picker sheet's pure logic (spec/15 § Folder picker sheet).

import { describe, it, expect } from 'vitest';
import { buildRecentFolders, filterRows } from '../src/lib/folderPicker';
import type { ChatRow } from '../src/stores/types';

const chat = (p: Partial<ChatRow> & { chatId: string }): ChatRow =>
  ({ hostId: 'd1', folder: '', status: 'active', lastUpdated: 1, jobId: null, ...p }) as ChatRow;

describe('buildRecentFolders', () => {
  it('orders by recency, drops junk, job and deleted chats, dedupes, adds roots at 0', () => {
    const out = buildRecentFolders(
      {
        a: chat({ chatId: 'a', folder: '/p/old', lastUpdated: 1 }),
        b: chat({ chatId: 'b', folder: '/p/new', lastUpdated: 5 }),
        c: chat({ chatId: 'c', folder: '/p/new', lastUpdated: 7 }),
        j: chat({ chatId: 'j', folder: '/p/job', lastUpdated: 9, jobId: 'x' }),
        d: chat({ chatId: 'd', folder: '/p/gone', lastUpdated: 9, status: 'deleted' }),
        t: chat({ chatId: 't', folder: '/tmp', lastUpdated: 9 }),
      },
      { d1: { roots: ['/p/root', '/p/old'], recent: [] } },
    );
    expect(out.map((r) => [r.folder, r.lastUpdated])).toEqual([
      ['/p/new', 7],
      ['/p/old', 1],
      ['/p/root', 0],
    ]);
  });
  it('keeps the same folder on two hosts as two rows', () => {
    const out = buildRecentFolders(
      {
        a: chat({ chatId: 'a', folder: '/p/x' }),
        b: chat({ chatId: 'b', folder: '/p/x', hostId: 'd2' }),
      },
      {},
    );
    expect(out).toHaveLength(2);
  });
});

describe('filterRows', () => {
  const recents = [
    { folder: '/home/tom/projects/alpha', hostId: 'd1', lastUpdated: 2 },
    { folder: '/p/beta', hostId: 'd2', lastUpdated: 1 },
  ];
  it('matches name or short path and narrows by host', () => {
    expect(filterRows(recents, 'alp', 'all').map((r) => r.name)).toEqual(['alpha']);
    expect(filterRows(recents, 'projects', 'all').map((r) => r.name)).toEqual(['alpha']);
    expect(filterRows(recents, '', 'd2').map((r) => r.name)).toEqual(['beta']);
    expect(filterRows(recents, '', 'all')).toHaveLength(2);
  });
});
