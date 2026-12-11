// The Chats tab's list layout (spec/15 ## Chats tab): which entries, in what order, and
// each row's place in its card. The roster index decides what is in which section; this
// pins how that becomes the flat list the screen draws.

import { describe, it, expect, beforeEach } from 'vitest';
import { folderGroupKey, SNOOZE_UNTIL_COMPLETE, SPECIAL_THREAD_IDS } from '@patch/wire';
import {
  buildList,
  cardPos,
  entryKey,
  type Grouping,
  type ListEntry,
  type ListInput,
} from '../src/lib/chatList';
import { useChatStore } from '../src/stores/chatStore';

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];

function row(overrides: Partial<HydrateRow> & { chatId: string }): HydrateRow {
  const merged: HydrateRow = {
    name: overrides.chatId,
    folder: '/work',
    hostId: 'h1',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    lastUserActivity: 0,
    ...overrides,
  };
  if (overrides.lastUpdated !== undefined && overrides.lastUserActivity === undefined) {
    merged.lastUserActivity = overrides.lastUpdated;
  }
  return merged;
}

const seed = (...rows: HydrateRow[]): void => useChatStore.getState().hydrate(rows);

function list(over: Partial<ListInput> = {}): ListEntry[] {
  return buildList({
    rows: useChatStore.getState().chats,
    query: '',
    unread: null,
    stateFilter: 'all',
    grouping: { by: 'project' },
    manager: false,
    drafts: false,
    hostNames: { h1: 'Work Mac', h2: 'Home Server' },
    ...over,
  });
}

/** The list as a short readable script: headers by label, rows by id with their place in the card. */
function outline(entries: ListEntry[]): string[] {
  return entries.map((e) => {
    switch (e.kind) {
      case 'header':
        return `# ${e.label}`;
      case 'row':
        return `${e.chatId} ${e.pos}`;
      case 'snoozed-line':
        return `snoozed ${e.pos}`;
      default:
        return e.kind;
    }
  });
}

beforeEach(() => useChatStore.getState()._reset());

describe('cardPos', () => {
  it('is first, middle and last, or only', () => {
    expect([0, 1, 2].map((i) => cardPos(i, 3))).toEqual(['first', 'middle', 'last']);
    expect(cardPos(0, 1)).toBe('only');
    expect(cardPos(0, 2)).toBe('first');
    expect(cardPos(1, 2)).toBe('last');
  });
});

describe('Pinned and projects', () => {
  it('Pinned first, newest pin first, then a card per project A→Z', () => {
    seed(
      row({ chatId: 'p-old', pinned: true, pinnedAt: 1 }),
      row({ chatId: 'p-new', pinned: true, pinnedAt: 2 }),
      row({ chatId: 'b1', folder: '/b' }),
      row({ chatId: 'a1', folder: '/a' }),
      row({ chatId: 'a2', folder: '/a', lastUserActivity: 5 }),
    );
    expect(outline(list())).toEqual([
      '# Pinned',
      'p-new first',
      'p-old last',
      '# a',
      'a2 first',
      'a1 last',
      '# b',
      'b1 only',
      'recent',
    ]);
  });

  it('orders folders by path, so a folder comes before one that merely extends its name', () => {
    seed(row({ chatId: 'x', folder: '/work-two' }), row({ chatId: 'y', folder: '/work' }));
    expect(outline(list()).filter((l) => l.startsWith('#'))).toEqual(['# work', '# work-two']);
  });

  const labels = (): string[] =>
    list()
      .filter((e) => e.kind === 'header')
      .map((e) => (e as { label: string }).label);

  it('names a project by its folder, with the host only where another host has a project of that name', () => {
    seed(
      row({ chatId: 'a', folder: '/home/a/portfolio', hostId: 'h1' }),
      row({ chatId: 'b', folder: '/srv/portfolio', hostId: 'h2' }),
      row({ chatId: 'c', folder: '/home/c/other' }),
      row({ chatId: 'd', folder: '' }),
    );
    expect(labels()).toEqual([
      '(no folder)',
      'portfolio (Work Mac)',
      'other',
      'portfolio (Home Server)',
    ]);
  });

  it('keeps one card per folder and host, so the same path on two hosts is two projects', () => {
    seed(
      row({ chatId: 'a', hostId: 'h1' }),
      row({ chatId: 'b', hostId: 'h2' }),
      row({ chatId: 'c', hostId: 'h2' }),
    );
    expect(outline(list()).filter((l) => l.startsWith('#'))).toEqual([
      '# work (Work Mac)',
      '# work (Home Server)',
    ]);
  });

  it('a project header carries its project for the actions on the whole project; Pinned has none', () => {
    seed(row({ chatId: 'p', pinned: true, pinnedAt: 1 }), row({ chatId: 'a' }));
    const headers = list().filter((e) => e.kind === 'header') as {
      project?: { folder: string; hostId: string };
    }[];
    expect(headers.map((h) => h.project)).toEqual([
      undefined,
      expect.objectContaining({ folder: '/work', hostId: 'h1' }),
    ]);
  });

  it("orders a project's rows by the user's last activity, never by an agent's", () => {
    seed(
      row({ chatId: 'old', lastUserActivity: 1, lastUpdated: 500 }),
      row({ chatId: 'new', lastUserActivity: 9, lastUpdated: 2 }),
    );
    expect(outline(list()).slice(1, 3)).toEqual(['new first', 'old last']);
  });

  it('leaves hidden, archived, deleted and continued chats out', () => {
    seed(
      row({ chatId: 'ok' }),
      row({ chatId: 'h', hidden: true }),
      row({ chatId: 'x', status: 'archived' }),
      row({ chatId: 'd', status: 'deleted' }),
    );
    expect(outline(list())).toEqual(['# work', 'ok only', 'recent']);
  });
});

describe('Snoozed', () => {
  const later = Date.now() + 3_600_000;

  it('closes its project card with one line for the project’s snoozed chats', () => {
    seed(row({ chatId: 'a' }), row({ chatId: 'z', snoozedUntil: later }));
    expect(outline(list())).toEqual(['# work', 'a first', 'snoozed last', 'recent']);
    const line = list().find((e) => e.kind === 'snoozed-line') as { count: string; back: string };
    expect(line.count).toBe('1 snoozed');
  });

  it('keeps a project whose chats are all snoozed, as a card of that line alone', () => {
    seed(row({ chatId: 'z', snoozedUntil: SNOOZE_UNTIL_COMPLETE }));
    expect(outline(list())).toEqual(['# work', 'snoozed only', 'recent']);
  });

  it('draws no line while a search or filter narrows the list', () => {
    seed(row({ chatId: 'a', name: 'apple' }), row({ chatId: 'z', snoozedUntil: later }));
    expect(outline(list({ query: 'apple' }))).toEqual(['# work', 'a only']);
  });
});

describe('Manager and Drafts', () => {
  it('Manager leads when on, and answers only the search', () => {
    seed(row({ chatId: SPECIAL_THREAD_IDS.manager, name: 'Manager' }), row({ chatId: 'a' }));
    expect(list({ manager: true })[0]).toEqual({
      kind: 'manager',
      chatId: SPECIAL_THREAD_IDS.manager,
    });
    expect(list({ manager: false }).some((e) => e.kind === 'manager')).toBe(false);
    expect(list({ manager: true, query: 'zzz' }).some((e) => e.kind === 'manager')).toBe(false);
    expect(list({ manager: true, stateFilter: 'failed' })[0]!.kind).toBe('manager');
  });

  it('Drafts come after Manager and before Pinned, and only while nothing is filtered', () => {
    seed(
      row({ chatId: SPECIAL_THREAD_IDS.manager }),
      row({ chatId: 'p', pinned: true, pinnedAt: 1 }),
    );
    expect(outline(list({ manager: true, drafts: true })).slice(0, 3)).toEqual([
      'manager',
      'drafts',
      '# Pinned',
    ]);
    expect(list({ drafts: true, query: 'p' }).some((e) => e.kind === 'drafts')).toBe(false);
    expect(list({ drafts: false }).some((e) => e.kind === 'drafts')).toBe(false);
  });
});

describe('one predicate: search, Unread and state', () => {
  beforeEach(() =>
    seed(
      row({ chatId: 'pin', name: 'Pinned pancakes', pinned: true, pinnedAt: 1 }),
      row({ chatId: 'f1', name: 'Folder pancakes' }),
      row({ chatId: 'f2', name: 'Folder waffles' }),
      row({ chatId: 'bad', name: 'Broken', chatStatus: { state: 'failed', since: 0 } }),
    ),
  );
  const ids = (entries: ListEntry[]): string[] =>
    entries.filter((e) => e.kind === 'row').map((e) => (e as { chatId: string }).chatId);

  it('a query narrows Pinned and projects alike, case-insensitively, dropping groups with no match', () => {
    expect(ids(list({ query: 'PANCAKES' }))).toEqual(['pin', 'f1']);
    expect(outline(list({ query: 'waffles' }))).toEqual(['# work', 'f2 only']);
  });

  it('a query that matches nothing is the search empty state', () => {
    expect(list({ query: 'zzz' })).toEqual([{ kind: 'empty', reason: 'search' }]);
  });

  it('Unread keeps what the predicate holds and offers neither Recent projects nor Drafts', () => {
    const entries = list({ unread: (r) => r.chatId === 'f2', drafts: true });
    expect(outline(entries)).toEqual(['# work', 'f2 only']);
    expect(list({ unread: () => false })).toEqual([{ kind: 'empty', reason: 'unread' }]);
  });

  it('a state filter keeps the rows in that state', () => {
    expect(ids(list({ stateFilter: 'failed' }))).toEqual(['bad']);
    expect(list({ stateFilter: 'working' })).toEqual([{ kind: 'empty', reason: 'state' }]);
  });

  it('the three narrow together', () => {
    expect(ids(list({ query: 'broken', stateFilter: 'failed', unread: () => true }))).toEqual([
      'bad',
    ]);
    expect(ids(list({ query: 'pancakes', stateFilter: 'failed' }))).toEqual([]);
  });
});

describe('grouping', () => {
  it('by status, the same cards under a heading each, in desktop order', () => {
    seed(
      row({ chatId: 'w', chatStatus: { state: 'running', since: 0 } }),
      row({ chatId: 'f', chatStatus: { state: 'failed', since: 0 } }),
      row({ chatId: 'f2', chatStatus: { state: 'failed', since: 0 }, lastUserActivity: 3 }),
      row({ chatId: 'p', pinned: true, pinnedAt: 1 }),
    );
    expect(outline(list({ grouping: { by: 'status' } }))).toEqual([
      '# Pinned',
      'p only',
      '# Failed',
      'f2 first',
      'f last',
      '# Working',
      'w only',
    ]);
  });

  it('by tasks, hands the rows to the tasks layout and shows no project cards', () => {
    seed(row({ chatId: 'a' }), row({ chatId: 'b' }));
    const grouping: Grouping = {
      by: 'tasks',
      input: {
        areas: [],
        tasks: [],
        loaded: true,
        loadError: null,
        areaOpen: () => true,
        unsortedOpen: true,
        ticked: {},
        addingIn: null,
      },
    };
    const entries = list({ grouping });
    expect(entries.some((e) => e.kind === 'header' && e.key === 'p:/work')).toBe(false);
    expect(
      entries
        .filter((e) => e.kind === 'tasks')
        .map((e) => (e as { entry: { kind: string } }).entry.kind),
    ).toEqual(['new-area', 'unsorted', 'unsorted-chat', 'unsorted-chat']);
  });
});

describe('empty and Recent projects', () => {
  it('no chats at all says so, still offering Recent projects', () => {
    expect(list()).toEqual([
      { kind: 'empty', reason: 'chats' },
      { kind: 'recent', shown: [] },
    ]);
  });

  it('only hidden or archived chats is the same nothing', () => {
    seed(row({ chatId: 'h', hidden: true }), row({ chatId: 'x', status: 'archived' }));
    expect(list()[0]).toEqual({ kind: 'empty', reason: 'chats' });
  });

  it('Recent projects comes last, told which folders already have a card', () => {
    seed(
      row({ chatId: 'a', folder: '/a' }),
      row({ chatId: 'z', folder: '/z', snoozedUntil: Date.now() + 1e6 }),
    );
    const last = list().at(-1)!;
    expect(last).toEqual({
      kind: 'recent',
      shown: [folderGroupKey('h1', '/a'), folderGroupKey('h1', '/z')],
    });
  });

  it('is absent under other groupings', () => {
    seed(row({ chatId: 'a' }));
    expect(list({ grouping: { by: 'status' } }).some((e) => e.kind === 'recent')).toBe(false);
  });
});

describe('keys', () => {
  it('are unique across a list', () => {
    seed(
      row({ chatId: 'p', pinned: true, pinnedAt: 1 }),
      row({ chatId: 'a', folder: '/a' }),
      row({ chatId: 'b', folder: '/b', snoozedUntil: Date.now() + 1e6 }),
    );
    const keys = list({ drafts: true }).map(entryKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('at scale', () => {
  it('lays out 20,000 listed chats and ignores the 11,700 hidden and archived ones in the store', () => {
    const rows = Array.from({ length: 20_000 }, (_, i) =>
      row({ chatId: `c${i}`, folder: `/f${i % 50}`, lastUserActivity: i }),
    );
    const cold = [
      ...Array.from({ length: 10_000 }, (_, i) => row({ chatId: `h${i}`, hidden: true })),
      ...Array.from({ length: 1_700 }, (_, i) => row({ chatId: `x${i}`, status: 'archived' })),
    ];
    seed(...rows, ...cold);
    const started = performance.now();
    const entries = list();
    const took = performance.now() - started;
    expect(entries.filter((e) => e.kind === 'row')).toHaveLength(20_000);
    expect(entries.filter((e) => e.kind === 'header')).toHaveLength(50);
    expect(entries.filter((e) => e.kind === 'row' && e.pos === 'first')).toHaveLength(50);
    expect(took).toBeLessThan(2_000);
  });

  it('a search over them is one pass too', () => {
    seed(
      ...Array.from({ length: 20_000 }, (_, i) =>
        row({ chatId: `c${i}`, name: i === 7_777 ? 'needle' : `n${i}` }),
      ),
    );
    expect(outline(list({ query: 'needle' }))).toEqual(['# work', 'c7777 only']);
  });
});
