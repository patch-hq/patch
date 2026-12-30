// Chats tab — search (spec/15 ## Chats tab § Search, spec/03 § Chat search).
// The header's search button opens a field. Pins:
//   - a query too short to send (one character) filters every section locally,
//     instantly, and sends nothing
//   - a longer one is sent to `GET /api/chats/search`, debounced, once; only the
//     latest answer renders, and the previous hits stay while it reloads
//   - chips carry per-group counts; tapping one refetches with `exclude`, and
//     closing the search resets them
//   - one flat ranked list; a failure is a visible row; zero hits is the empty state
//   - an index still catching up is one quiet line
//   - tapping a hit opens the chat with the matched message's seq
//   - the view row is hidden while results show
//   - opening search fetches no lifecycle list: the server's search covers what is not loaded

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ChatSearchHit, ChatSearchResponse } from '@patch/wire';
import {
  renderRN,
  findHost,
  findAllHost,
  queryHost,
  byLabel,
  byTestId,
  hasText,
  textOf,
  actSync,
  actAsync,
} from './testUtils/render';
import ChatsScreen from '../app/(tabs)/chats';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { __emitTabPress, __resetRouterMock, routerMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
const { listChatsPageSpy, searchSpy } = vi.hoisted(() => ({
  listChatsPageSpy: vi.fn(),
  searchSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    listChatsPage: listChatsPageSpy,
    listChatFolders: vi.fn().mockResolvedValue({ folders: [] }),
    searchChats: searchSpy,
  },
}));

type HydrateRow = Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number];

function row(overrides: Partial<HydrateRow> & { chatId: string }): HydrateRow {
  return {
    name: null,
    folder: '',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 0,
    snoozedUntil: null,
    ...overrides,
  };
}

function hit(overrides: Partial<ChatSearchHit> & { chatId: string }): ChatSearchHit {
  return {
    hostId: 'd1',
    name: null,
    preview: null,
    folder: '/home/tom/work',
    status: 'active',
    section: 'folders',
    pinned: false,
    snoozedUntil: null,
    lastUpdated: Date.now(),
    jobId: null,
    nameMatch: false,
    nameHighlights: [],
    messageMatches: 0,
    snippet: null,
    ...overrides,
  };
}

const COUNTS = { active: 5, snoozed: 2, archived: 7, hidden: 1 };

function answer(
  hits: ChatSearchHit[],
  opts: { indexing?: ChatSearchResponse['indexing'] } = {},
): ChatSearchResponse {
  return {
    query: 'q',
    hits,
    total: hits.length,
    nextOffset: null,
    counts: COUNTS,
    indexing: opts.indexing ?? null,
  };
}

/** A promise the test settles by hand — for answers that land out of order. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
} {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const IN_AN_HOUR = Date.now() + 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  __clearAllMmkv();
  listChatsPageSpy.mockReset();
  searchSpy.mockReset().mockResolvedValue(answer([]));
  useChatStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
    hosts: {},
  });
  useUiStore.setState({ errors: [] });
  __resetRouterMock();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Every section, each with one chat named "<section> pancakes" and one other. */
function hydrateEverySection(): void {
  useChatStore
    .getState()
    .hydrate([
      row({ chatId: 'thread_manager', name: 'Manager pancakes' }),
      row({ chatId: 'thread_speakers', name: 'Speakers pancakes' }),
      row({ chatId: 'p1', name: 'Pinned pancakes', pinned: true, pinnedAt: 1 }),
      row({ chatId: 'p2', name: 'Pinned other', pinned: true, pinnedAt: 2 }),
      row({ chatId: 'f1', name: 'Folder pancakes', folder: '/work' }),
      row({ chatId: 'f2', name: 'Folder other', folder: '/work' }),
      row({ chatId: 's1', name: 'Snoozed pancakes', snoozedUntil: IN_AN_HOUR }),
      row({ chatId: 's2', name: 'Snoozed other', snoozedUntil: IN_AN_HOUR }),
      row({ chatId: 'a1', name: 'Archived pancakes', status: 'archived', lastUpdated: 1 }),
      row({ chatId: 'a2', name: 'Archived other', status: 'archived', lastUpdated: 2 }),
    ]);
}

function openSearch(r: ReturnType<typeof renderRN>): void {
  actSync(() => findHost(r.root, byLabel('Search chats')).props.onPress());
}
function type(r: ReturnType<typeof renderRN>, q: string): void {
  actSync(() => findHost(r.root, byLabel('chats-search')).props.onChangeText(q));
}
/** Let the debounce run out and the (mocked) request settle. */
async function settle(ms = 300): Promise<void> {
  await actAsync(async () => {
    vi.advanceTimersByTime(ms);
  });
  await actAsync(async () => {});
}
function hits(r: ReturnType<typeof renderRN>): string[] {
  return findAllHost(r.root, byTestId('chat-search-hit')).map((h) => textOf(h));
}
function press(r: ReturnType<typeof renderRN>, id: string): void {
  actSync(() => findHost(r.root, byTestId(id)).props.onPress());
}

describe('one character — the instant local filter', () => {
  it('filters every section locally and sends nothing', async () => {
    hydrateEverySection();
    useChatStore.getState().hydrate([row({ chatId: 'z1', name: 'Zebra', folder: '/zoo' })]);
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'z');
    expect(hasText(r.root, 'Zebra')).toBe(true);
    expect(hasText(r.root, 'zoo')).toBe(true);
    expect(hasText(r.root, 'Folder other')).toBe(false);
    await settle(1000);
    expect(searchSpy).not.toHaveBeenCalled();
    expect(queryHost(r.root, byTestId('chat-search-searching'))).toBeNull();
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('a whitespace-only query shows the normal list', () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, '   ');
    expect(hasText(r.root, 'Folder other')).toBe(true);
  });

  it('a search that matches nothing on a phone with no archived or hidden chats still says "No matches", not "No chats yet"', async () => {
    useChatStore
      .getState()
      .hydrate([row({ chatId: 'only', name: 'Only chat', folder: '/a', lastUpdated: 1 })]);
    const r = renderRN(<ChatsScreen />);
    await actAsync(async () => undefined);
    openSearch(r);
    type(r, 'q');
    expect(hasText(r.root, 'No matches')).toBe(true);
    expect(hasText(r.root, 'No chats yet')).toBe(false);
  });

  it('one character that matches nothing shows the chat-search empty state', () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'q');
    expect(hasText(r.root, 'No matches')).toBe(true);
    expect(hasText(r.root, 'Folder other')).toBe(false);
  });
});

describe('server search — request', () => {
  it('debounces typing into ONE request for the settled, trimmed query, leaving hidden chats out', async () => {
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pa');
    type(r, 'pan');
    type(r, '  pancake ');
    await settle(299);
    expect(searchSpy).not.toHaveBeenCalled();
    await settle(1);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(searchSpy.mock.calls[0]![0]).toBe('pancake');
    expect(searchSpy.mock.calls[0]![1]).toMatchObject({ exclude: ['hidden'] });
  });

  it('shows "Searching…" until the first answer, with no local stand-in', async () => {
    hydrateEverySection();
    const d = deferred<ChatSearchResponse>();
    searchSpy.mockReturnValue(d.promise);
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    expect(hasText(r.root, 'Searching…')).toBe(true);
    expect(hasText(r.root, 'Folder pancakes')).toBe(false);
    await settle();
    d.resolve(answer([hit({ chatId: 'c1', name: 'Server hit' })]));
    await settle(0);
    expect(hasText(r.root, 'Searching…')).toBe(false);
    expect(hits(r)).toHaveLength(1);
  });

  it('drops an earlier answer that lands after a later one, and aborts it', async () => {
    const first = deferred<ChatSearchResponse>();
    const second = deferred<ChatSearchResponse>();
    searchSpy.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'alpha');
    await settle();
    type(r, 'beta');
    await settle();
    expect(searchSpy.mock.calls[0]![1].signal.aborted).toBe(true);
    second.resolve(answer([hit({ chatId: 'b', name: 'Beta hit' })]));
    await settle(0);
    first.resolve(answer([hit({ chatId: 'a', name: 'Alpha hit' })]));
    await settle(0);
    expect(hits(r)).toHaveLength(1);
    expect(hasText(r.root, 'Beta hit')).toBe(true);
    expect(hasText(r.root, 'Alpha hit')).toBe(false);
  });

  it('keeps the previous hits while a changed query reloads', async () => {
    const next = deferred<ChatSearchResponse>();
    searchSpy
      .mockResolvedValueOnce(answer([hit({ chatId: 'a', name: 'Alpha hit' })]))
      .mockReturnValueOnce(next.promise);
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'alpha');
    await settle();
    type(r, 'alphas');
    await settle();
    expect(hasText(r.root, 'Alpha hit')).toBe(true);
    expect(hasText(r.root, 'Searching…')).toBe(false);
    next.resolve(answer([hit({ chatId: 'b', name: 'Next hit' })]));
    await settle(0);
    expect(hasText(r.root, 'Alpha hit')).toBe(false);
    expect(hasText(r.root, 'Next hit')).toBe(true);
  });

  it('a search held by a down link says it runs when back online, not an error', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    searchSpy.mockReturnValue(new Promise(() => {}));
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    await settle();
    expect(textOf(findHost(r.root, byTestId('chat-search-waiting')))).toBe(
      'Searches when you’re back online',
    );
    expect(queryHost(r.root, byTestId('chat-search-error'))).toBeNull();
  });

  it('a failed search is a visible row with the plain sentence, not a toast', async () => {
    searchSpy.mockRejectedValue(new Error('boom'));
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    await settle();
    expect(textOf(findHost(r.root, byTestId('chat-search-error')))).toBe('Search failedRetry');
    expect(useUiStore.getState().errors).toEqual([]);
  });
});

describe('server search — sort', () => {
  it('asks again in the order picked, keeps it for the next query, and resets on close', async () => {
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'one');
    await settle();
    expect(searchSpy.mock.lastCall![1].sort).toEqual({ by: 'relevance', dir: 'desc' });
    expect(textOf(findHost(r.root, byTestId('chat-search-sort')))).toBe('Relevance');
    press(r, 'chat-search-sort');
    expect(queryHost(r.root, byTestId('sort-dir-asc'))).toBeNull();
    press(r, 'sort-name');
    press(r, 'sort-dir-desc');
    press(r, 'sheet-done');
    await settle();
    expect(queryHost(r.root, byTestId('sort-sheet'))).toBeNull();
    expect(searchSpy.mock.lastCall![1].sort).toEqual({ by: 'name', dir: 'desc' });
    expect(textOf(findHost(r.root, byTestId('chat-search-sort')))).toBe('Name, z to a');
    type(r, 'ones');
    await settle();
    expect(searchSpy.mock.lastCall![1].sort).toEqual({ by: 'name', dir: 'desc' });
    actSync(() => __emitTabPress());
    openSearch(r);
    type(r, 'one');
    await settle();
    expect(searchSpy.mock.lastCall![1].sort).toEqual({ by: 'relevance', dir: 'desc' });
  });
});

describe('server search — chips', () => {
  it('shows a chip per group with its count, and tapping one refetches without that group', async () => {
    searchSpy.mockResolvedValue(answer([hit({ chatId: 'c1', name: 'One' })]));
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'one');
    await settle();
    expect(textOf(findHost(r.root, byTestId('chat-search-chips')))).toBe(
      'Active 5Snoozed 2Archived 7Hidden 1Relevance',
    );
    press(r, 'chat-search-chip-archived');
    await settle(0);
    expect(searchSpy.mock.calls.at(-1)![1]).toMatchObject({ exclude: ['hidden', 'archived'] });
    // Counts are the server's, counted before exclude.
    expect(textOf(findHost(r.root, byTestId('chat-search-chip-archived')))).toBe('Archived 7');
    press(r, 'chat-search-chip-hidden');
    await settle(0);
    expect(searchSpy.mock.calls.at(-1)![1]).toMatchObject({ exclude: ['archived'] });
  });

  it('closing the search puts the groups back to the default', async () => {
    searchSpy.mockResolvedValue(answer([]));
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'one');
    await settle();
    press(r, 'chat-search-chip-hidden');
    await settle(0);
    actSync(() => findHost(r.root, byLabel('Close search')).props.onPress());
    openSearch(r);
    type(r, 'one');
    await settle();
    expect(searchSpy.mock.calls.at(-1)![1]).toMatchObject({ exclude: ['hidden'] });
  });

  it('hides the view row while results show', async () => {
    searchSpy.mockResolvedValue(answer([]));
    const r = renderRN(<ChatsScreen />);
    expect(queryHost(r.root, byTestId('chats-view-row'))).not.toBeNull();
    openSearch(r);
    type(r, 'one');
    expect(queryHost(r.root, byTestId('chats-view-row'))).toBeNull();
    type(r, 'o');
    expect(queryHost(r.root, byTestId('chats-view-row'))).not.toBeNull();
  });
});

describe('server search — results', () => {
  it('zero hits is the empty-search state, chips still shown', async () => {
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'nothing');
    await settle();
    expect(hasText(r.root, 'No matches')).toBe(true);
    expect(queryHost(r.root, byTestId('chat-search-chips'))).not.toBeNull();
  });

  it('says the index is still catching up, and only then', async () => {
    searchSpy.mockResolvedValueOnce(answer([], { indexing: { chatsDone: 3, chatsTotal: 9 } }));
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'one');
    await settle();
    expect(textOf(findHost(r.root, byTestId('chat-search-indexing')))).toBe(
      'Still indexing: some messages not searched yet',
    );
    searchSpy.mockResolvedValueOnce(answer([]));
    type(r, 'two');
    await settle();
    expect(queryHost(r.root, byTestId('chat-search-indexing'))).toBeNull();
  });

  it('draws the name and snippet with their matches marked, and the meta line', async () => {
    searchSpy.mockResolvedValue(
      answer([
        hit({
          chatId: 'c1',
          name: 'Pancake recipes',
          nameMatch: true,
          nameHighlights: [[0, 7]],
          section: 'archived',
          folder: '/home/tom/kitchen',
          messageMatches: 3,
          snippet: {
            text: 'how thick should pancake batter be',
            highlights: [[17, 24]],
            role: 'user',
            seq: 42,
            createdAt: null,
          },
        }),
      ]),
    );
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancake');
    await settle();
    const row = findHost(r.root, byTestId('chat-search-hit'));
    const marks = findAllHost(row, byTestId('chat-search-mark')).map((m) => textOf(m));
    expect(marks).toEqual(['Pancake', 'pancake']);
    expect(textOf(findHost(row, byTestId('chat-search-snippet')))).toBe(
      'You: how thick should pancake batter be',
    );
    expect(textOf(row)).toContain('kitchen · Archived · 3 matches');
  });

  it('tapping a hit opens the chat at the matched message, and leaves the search in place', async () => {
    hydrateEverySection();
    searchSpy.mockResolvedValue(
      answer([
        hit({
          chatId: 'c1',
          name: 'With seq',
          snippet: { text: 'x', highlights: [], role: 'assistant', seq: 42, createdAt: null },
        }),
        hit({ chatId: 'c2', name: 'Name only', section: 'archived', status: 'archived' }),
      ]),
    );
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'with');
    await settle();
    const [withSeq, nameOnly] = findAllHost(r.root, byTestId('chat-search-hit'));
    actSync(() => withSeq!.props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/chats/[chatId]',
      params: { chatId: 'c1', seq: '42' },
    });
    actSync(() => nameOnly!.props.onPress());
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/chats/[chatId]',
      params: { chatId: 'c2' },
    });
    expect(queryHost(r.root, byLabel('chats-search'))).not.toBeNull();
    expect(hasText(r.root, 'Folder other')).toBe(false);
  });

  it('titles a hit by its name, else its preview, else "New chat" — never a raw id', async () => {
    searchSpy.mockResolvedValue(
      answer([
        hit({ chatId: 'a', name: 'chat_01ABCDEFGHJKMNPQRSTVWXYZ', preview: 'First words' }),
        hit({ chatId: 'b', name: null, preview: null }),
      ]),
    );
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'first');
    await settle();
    const [a, b] = hits(r);
    expect(a!.startsWith('First words')).toBe(true);
    expect(a).not.toContain('chat_01ABC');
    expect(b!.startsWith('New chat')).toBe(true);
  });
});

describe('search — clearing and closing', () => {
  it('clearing the text restores the normal list, collapse state and all', () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    type(r, '');
    expect(hasText(r.root, 'Folder other')).toBe(true);
    expect(hasText(r.root, 'Archived pancakes')).toBe(false);
  });

  it('Escape in the search field closes the search', () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    actSync(() =>
      findHost(r.root, byLabel('chats-search')).props.onKeyPress({
        nativeEvent: { key: 'Escape' },
      }),
    );
    expect(queryHost(r.root, byLabel('chats-search'))).toBeNull();
  });

  it('closing the search drops the query, so reopening starts clean', async () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    actSync(() => findHost(r.root, byLabel('Close search')).props.onPress());
    expect(hasText(r.root, 'Folder other')).toBe(true);
    await settle();
    expect(searchSpy).not.toHaveBeenCalled();
    openSearch(r);
    expect(findHost(r.root, byLabel('chats-search')).props.value).toBe('');
  });
});

describe('search — Chats tab press', () => {
  it('pressing the Chats tab closes search and drops the query', () => {
    hydrateEverySection();
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    type(r, 'pancakes');
    actSync(() => __emitTabPress());
    expect(queryHost(r.root, byLabel('chats-search'))).toBeNull();
    openSearch(r);
    expect(findHost(r.root, byLabel('chats-search')).props.value).toBe('');
  });
});

describe('search — lifecycle lists', () => {
  it('opening search fetches no hidden or archived chats: the server search covers them', async () => {
    const r = renderRN(<ChatsScreen />);
    openSearch(r);
    await actAsync(async () => {});
    expect(listChatsPageSpy).not.toHaveBeenCalled();
  });
});
