// Folder-picker option ordering (spec/04 § Folders, spec/15 § New chat flow).
// The picker offers host-owned folders FIRST, then folders seen in chats,
// deduped — the user taps a known folder rather than typing a path.

import { describe, it, expect } from 'vitest';
import { folderOptions, defaultFolder } from '../src/lib/folderOptions';
import { buildRecentFolders, filterRows } from '../src/lib/folderPicker';
import { changedNames, sortEntries } from '../src/components/files/FolderList';
import { type ChatRow } from '@patch/client';

describe('folderOptions', () => {
  it('lists host folders first, then chat folders', () => {
    expect(folderOptions(['/daemon/a', '/daemon/b'], ['/chat/c'])).toEqual([
      '/daemon/a',
      '/daemon/b',
      '/chat/c',
    ]);
  });

  it('de-dupes a folder present in both sources (host wins the slot)', () => {
    expect(folderOptions(['/shared', '/daemon/x'], ['/chat/y', '/shared'])).toEqual([
      '/shared',
      '/daemon/x',
      '/chat/y',
    ]);
  });

  it('renders the host folders even when there are no chats yet', () => {
    expect(folderOptions(['/daemon/only'], [])).toEqual(['/daemon/only']);
  });

  it('drops empty entries', () => {
    expect(folderOptions(['', '/daemon/a'], ['', '/chat/b'])).toEqual(['/daemon/a', '/chat/b']);
  });

  it('drops junk recents (/tmp, .patch/threads/*, dot-dirs) — spec/04 § Folders', () => {
    expect(
      folderOptions(
        ['/home/tom/projects/patch'],
        ['/tmp', '/app/.patch/threads/manager', '/home/tom/.config/x', '/home/tom/projects/real'],
      ),
    ).toEqual(['/home/tom/projects/patch', '/home/tom/projects/real']);
  });
});

describe('defaultFolder', () => {
  it('defaults to the most-recently-used chat folder', () => {
    expect(defaultFolder(['/daemon/a'], ['/chat/mru', '/chat/older'])).toBe('/chat/mru');
  });

  it('falls back to the first host folder on a fresh install (no chats)', () => {
    expect(defaultFolder(['/daemon/a', '/daemon/b'], [])).toBe('/daemon/a');
  });

  it('returns empty when nothing is known', () => {
    expect(defaultFolder([], [])).toBe('');
  });

  it('skips a junk recent when picking the default (spec/04 § Folders)', () => {
    expect(defaultFolder(['/daemon/a'], ['/tmp', '/chat/real'])).toBe('/chat/real');
  });
});

// The folder picker sheet's pure logic (spec/15 § Folder picker sheet).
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

// The file browser's folder list.
describe('sortEntries', () => {
  it('puts folders first, then A→Z with numbers in order', () => {
    const sorted = sortEntries([
      { name: 'file10', type: 'file' },
      { name: 'zeta', type: 'dir' },
      { name: 'file2', type: 'file' },
      { name: '.env', type: 'file' },
      { name: 'Alpha', type: 'dir' },
    ]).map((e) => e.name);
    expect(sorted).toEqual(['Alpha', 'zeta', '.env', 'file2', 'file10']);
  });

  it('sorts ten thousand entries without delay', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({
      name: `n${(i * 7919) % 10_000}`,
      type: 'file' as const,
    }));
    const start = performance.now();
    sortEntries(many);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('changedNames', () => {
  it('names the entries of a folder that are, or hold, a changed file', () => {
    const changed = new Set(['/p/src/a.ts', '/p/src/deep/b.ts', '/p/README.md', '/q/x']);
    expect([...changedNames('/p', changed)].sort()).toEqual(['README.md', 'src']);
    expect([...changedNames('/', changed)].sort()).toEqual(['p', 'q']);
    expect(changedNames('/p/src', changed).has('deep')).toBe(true);
  });
});
