import { describe, expect, it } from 'vitest';
import {
  buildFolderGroups,
  buildGroupOptions,
  mostRecentPair,
  resolveSkillLink,
} from '../editor/pickers.js';

describe('resolveSkillLink', () => {
  const CHATS = [{ chatId: 'c1', folder: '/p', hostId: 'd1' }];
  const base = { hostId: 'd1', folder: '/p', chats: CHATS };

  it('is silent (not an explanation) when no skill is chosen', () => {
    expect(resolveSkillLink({ ...base, skill: '', paths: { a: '/p/a.md' } })).toBeNull();
  });

  it('does not treat a sibling folder with a shared prefix as inside the folder', () => {
    // `/project-other` starts with `/project` as a STRING but is a different
    // directory — a prefix test without the separator would link into it.
    expect(
      resolveSkillLink({
        hostId: 'd1',
        folder: '/project',
        chats: [{ chatId: 'c1', folder: '/project', hostId: 'd1' }],
        skill: 'a',
        paths: { a: '/project-other/.claude/skills/a.md' },
      }),
    ).toEqual({ reason: 'skill lives outside this folder' });
  });

  it('picks the chat on the SAME host when two chats share a folder path', () => {
    // The same path exists on two hosts; only the action's own host can
    // open the file the job actually runs.
    expect(
      resolveSkillLink({
        ...base,
        hostId: 'd2',
        chats: [
          { chatId: 'c1', folder: '/p', hostId: 'd1' },
          { chatId: 'c2', folder: '/p', hostId: 'd2' },
        ],
        skill: 'a',
        paths: { a: '/p/a.md' },
      }),
    ).toEqual({ chatId: 'c2', path: 'a.md', name: 'a.md' });
  });

  // Todoist 6hfrrmrhG6GM3V36 — `paths` undefined (an old host with no
  // `paths` field at all) and `paths` present but missing one skill's key (a
  // host-level skill, e.g. chrome-cdp, genuinely absent from THIS host's
  // fetch) were conflated into the same "host does not report skill files"
  // message, which read as the host being incapable even when it answered
  // fine for every other skill.
  it('distinguishes an old host (no paths at all) from a skill missing on this host', () => {
    expect(resolveSkillLink({ ...base, skill: 'chrome-cdp', paths: undefined })).toEqual({
      reason: 'host does not report skill files',
    });
    // `plant` resolves fine from the SAME `paths` map that has no `chrome-cdp`
    // key — proving the fetch succeeded and this one skill simply isn't on
    // this host, not that the host can't answer at all.
    const paths = { plant: '/p/.claude/skills/plant/SKILL.md' };
    expect(resolveSkillLink({ ...base, skill: 'chrome-cdp', paths })).toEqual({
      reason: 'skill not found on this host',
    });
    expect(resolveSkillLink({ ...base, skill: 'plant', paths })).toEqual({
      chatId: 'c1',
      path: '.claude/skills/plant/SKILL.md',
      name: 'SKILL.md',
    });
  });
});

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

describe('buildGroupOptions', () => {
  it('returns every distinct non-empty group, alphabetical, deduped', () => {
    expect(
      buildGroupOptions([
        { group: 'Home' },
        { group: 'Finance' },
        { group: '' },
        { group: undefined },
        { group: 'Home' },
      ]),
    ).toEqual(['Finance', 'Home']);
  });

  it('is empty when no job carries a group', () => {
    expect(buildGroupOptions([{ group: '' }, {}])).toEqual([]);
  });
});
