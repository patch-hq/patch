import { describe, expect, it } from 'vitest';
import { buildFolderGroups, mostRecentPair } from '../lib/hostFolders.js';

// Recent-folder selection rule on the job editor (spec/04 § Folders,
// spec/14 § Jobs view). The editor's folder select and its MRU seed both read
// from chat history, so patch's own `threads/{manager,speakers}`
// working dirs were offered as projects — and, because a special thread is
// usually the most recently updated chat on the account, the seed CHOSE one.
describe('buildFolderGroups — excludes patch’s own thread folders', () => {
  const HOSTS = { d1: 'alpha' };

  it('drops a special thread’s folder learnt from chat history', () => {
    const groups = buildFolderGroups({
      registry: [],
      chats: [
        { chatId: 'thread_manager', folder: '/home/tom/.patch/threads/manager', hostId: 'd1' },
        { chatId: 'thread_speakers', folder: '/home/tom/.patch/threads/speakers', hostId: 'd1' },
        { chatId: 'c1', folder: '/home/tom/projects/alpha', hostId: 'd1' },
      ],
      hostNames: HOSTS,
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.folders).toEqual(['/home/tom/projects/alpha']);
  });

  // The chatId and the path test are independent (spec/04 § Folders). An
  // ordinary chat that happens to sit in a thread dir, or in scratch, is caught
  // by path alone.
  it('drops a thread dir and other junk paths reached from an ordinary chat', () => {
    const groups = buildFolderGroups({
      registry: [],
      chats: [
        { chatId: 'c1', folder: '/daemon-home/threads/manager', hostId: 'd1' },
        { chatId: 'c2', folder: '/tmp/scratch', hostId: 'd1' },
        { chatId: 'c3', folder: '/home/tom/projects/alpha', hostId: 'd1' },
      ],
      hostNames: HOSTS,
    });
    expect(groups[0]?.folders).toEqual(['/home/tom/projects/alpha']);
  });

  it('filters a host’s published recent list but never its configured roots', () => {
    const groups = buildFolderGroups({
      registry: [
        {
          hostId: 'd1',
          // A root deliberately placed in scratch is a user designation and
          // survives (spec/04 § Folders).
          roots: ['/tmp/work'],
          recent: ['/daemon-home/threads/speakers', '/home/tom/projects/alpha'],
        },
      ],
      chats: [],
      hostNames: HOSTS,
    });
    expect(groups[0]?.folders).toEqual(['/tmp/work', '/home/tom/projects/alpha']);
  });

  it('keeps a host group with no offerable folder at all', () => {
    // The group still has to exist — a typed path in the picker is the only way
    // to aim a job at a host patch has never been used on.
    const groups = buildFolderGroups({
      registry: [{ hostId: 'd1', roots: [], recent: [] }],
      chats: [
        { chatId: 'thread_manager', folder: '/home/tom/.patch/threads/manager', hostId: 'd1' },
      ],
      hostNames: HOSTS,
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.folders).toEqual([]);
  });
});

describe('mostRecentPair — the seed a new job starts from', () => {
  it('skips a special thread even when it is the most recent chat of all', () => {
    expect(
      mostRecentPair([
        {
          chatId: 'thread_manager',
          folder: '/home/tom/.patch/threads/manager',
          hostId: 'd1',
          lastUpdated: 9000,
        },
        { chatId: 'older', folder: '/home/tom/projects/alpha', hostId: 'd1', lastUpdated: 100 },
        { chatId: 'newest', folder: '/home/tom/projects/bravo', hostId: 'd1', lastUpdated: 200 },
      ]),
    ).toEqual({ folder: '/home/tom/projects/bravo', hostId: 'd1' });
  });

  it('skips a junk path reached from an ordinary chat', () => {
    expect(
      mostRecentPair([
        { chatId: 'c1', folder: '/daemon-home/threads/speakers', hostId: 'd1', lastUpdated: 900 },
        { chatId: 'c2', folder: '/tmp/scratch', hostId: 'd1', lastUpdated: 800 },
        { chatId: 'c3', folder: '/home/tom/projects/alpha', hostId: 'd1', lastUpdated: 100 },
      ]),
    ).toEqual({ folder: '/home/tom/projects/alpha', hostId: 'd1' });
  });

  // NO FALLBACK: with nothing but thread folders to learn from there is no
  // pair, so the editor stays on "Select a host and folder…" and save refuses.
  // Seeding a thread folder, or the folder without its host, would both be
  // worse than an empty field.
  it('returns null rather than settling for a thread folder', () => {
    expect(
      mostRecentPair([
        {
          chatId: 'thread_manager',
          folder: '/home/tom/.patch/threads/manager',
          hostId: 'd1',
          lastUpdated: 9000,
        },
      ]),
    ).toBeNull();
  });
});

// spec/08 § Recurrence — the structured builder, the raw RRULE fallback, and
// the natural-language translate path. Self-contained (own beforeEach) rather
// than nested in the main describe above, since it needs the same host/chat
// seeding but exercises a different trigger type end to end.

describe('buildFolderGroups — host names', () => {
  it('labels a named host and offers no host the list has not named', () => {
    const groups = buildFolderGroups({
      registry: [],
      chats: [
        { chatId: 'c1', folder: '/a/one', hostId: 'd1' },
        { chatId: 'c2', folder: '/b/two', hostId: 'd2' },
      ],
      hostNames: { d1: 'alpha' },
    });
    expect(groups.map((g) => g.label)).toEqual(['alpha']);
  });

  it('adds the id only where two hosts share a name', () => {
    const groups = buildFolderGroups({
      registry: ['d1', 'd2', 'd3'].map((hostId) => ({ hostId, roots: [], recent: [] })),
      chats: [],
      hostNames: { d1: 'mac', d2: 'mac', d3: 'homeserver' },
    });
    expect(groups.map((g) => g.label)).toEqual(['mac (d1)', 'mac (d2)', 'homeserver']);
  });
});
