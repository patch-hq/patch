// The sidebar's global chat search (spec/03 § Chat search): one field in the
// top band, debounced server search, only the latest query's answer renders,
// filter chips with counts, and nothing in the sidebar but field, chips and results.

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { shownPath } from './layoutFixtures.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import {
  CHAT_SEARCH_DEFAULT_EXCLUDE,
  type ChatSearchHit,
  type ChatSearchResponse,
} from '@patch/wire';
import { Sidebar } from '../components/Sidebar.js';
import { SEARCH_DEBOUNCE_MS } from '../components/search/useChatSearch.js';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';

function chat(
  over: Partial<ChatRow>,
): Parameters<ReturnType<typeof useChatStore.getState>['hydrate']>[0][number] {
  return {
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'auto',
    name: 'a chat',
    preview: null,
    folder: '/home/tom/projects/patch',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: Date.now(),
    jobId: null,
    snoozedUntil: null,
    pendingWake: null,
    todos: [],
    ...over,
  } as never;
}

function hit(over: Partial<ChatSearchHit>): ChatSearchHit {
  return {
    chatId: 'h1',
    hostId: 'd1',
    name: 'bus watch',
    preview: null,
    folder: '/home/tom/projects/bus',
    status: 'active',
    section: 'folders',
    pinned: false,
    snoozedUntil: null,
    lastUpdated: Date.now() - 3 * 3_600_000,
    jobId: null,
    nameMatch: true,
    nameHighlights: [[0, 3]],
    messageMatches: 0,
    snippet: null,
    ...over,
  };
}

function response(over: Partial<ChatSearchResponse> = {}): ChatSearchResponse {
  return {
    query: 'bus',
    hits: [],
    total: 0,
    nextOffset: null,
    counts: { active: 0, snoozed: 0, archived: 0, hidden: 0 },
    indexing: null,
    ...over,
  };
}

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

function renderSidebar(): void {
  render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
}

function type(value: string): void {
  fireEvent.change(screen.getByTestId('chat-search'), { target: { value } });
}

/** Run the debounce out and let the resolved request land. */
async function settle(ms = SEARCH_DEBOUNCE_MS): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('sidebar chat search', () => {
  let search: MockInstance<typeof api.searchChats>;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    useChatStore.getState()._reset();
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
    usePresenceStore.setState({ hosts: {}, connection: 'connected' });
    useUiStore.setState({
      searchOpen: true,
      searchQuery: '',
      searchExclude: CHAT_SEARCH_DEFAULT_EXCLUDE,
    });
    useListViewStore.setState({ filter: 'all', owed: {} });
    search = vi.spyOn(api, 'searchChats');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    useUiStore.getState().closeSearch();
  });

  function hitIds(): (string | null)[] {
    return screen.queryAllByTestId('chat-search-hit').map((el) => el.getAttribute('data-chat-id'));
  }

  it('opens from the search button as one focused field in place of the wordmark, marked for ⌘K/⌘F', () => {
    useUiStore.getState().closeSearch();
    useChatStore.getState().hydrate([chat({ chatId: 'c0', name: 'a chat' })]);
    renderSidebar();
    expect(screen.queryByTestId('chat-search')).toBeNull();
    fireEvent.click(screen.getByTestId('sb-search-open'));
    const field = screen.getByTestId('chat-search');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('type', 'search');
    expect(field).toHaveAttribute('data-search-input');
    expect(field).toHaveAttribute('placeholder', 'Search chats');
    expect(screen.queryByTestId('conn-dot')).toBeNull();
    expect(document.querySelectorAll('[data-search-input]')).toHaveLength(1);
  });

  it('a one-character query leaves the normal list alone and sends nothing', async () => {
    useChatStore.getState().hydrate([chat({ chatId: 'c1', name: 'bus watch' })]);
    renderSidebar();
    type('b');
    await settle(1000);
    expect(search).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-search-results')).toBeNull();
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
  });

  it('while searching the sidebar is the field, the chips and the results', async () => {
    useChatStore.getState().hydrate([chat({ chatId: 'c1', name: 'bus watch' })]);
    search.mockResolvedValue(response({ hits: [hit({ chatId: 'srv' })] }));
    renderSidebar();
    expect(screen.getByTestId('new-chat-fab')).toBeInTheDocument();
    type('bus');
    await settle();
    expect(screen.queryByTestId('new-chat-fab')).toBeNull();
    expect(screen.queryByTestId('chat-row-c1')).toBeNull();
    expect(screen.queryByTestId('sb-lifecycle')).toBeNull();
    expect(screen.queryByTestId('bottom-nav')).toBeNull();
    expect(screen.getByTestId('chat-search-filters')).toBeInTheDocument();
    expect(screen.getByTestId('chat-search-results')).toBeInTheDocument();
  });

  it('debounces: typing sends one request for the settled query, leaving hidden chats out', async () => {
    search.mockResolvedValue(response({ hits: [hit({ chatId: 'srv' })] }));
    renderSidebar();
    type('bu');
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    type('bus');
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS - 10);
    });
    expect(search).not.toHaveBeenCalled();
    await settle(10);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]![0]).toBe('bus');
    expect(search.mock.calls[0]![1].exclude).toEqual(['hidden']);
    expect(hitIds()).toEqual(['srv']);
  });

  it('chips show every group’s count; pressing one leaves the group out and re-asks', async () => {
    search.mockResolvedValue(
      response({
        hits: [hit({ chatId: 'a' })],
        counts: { active: 14, snoozed: 2, archived: 37, hidden: 61 },
      }),
    );
    renderSidebar();
    type('bus');
    await settle();
    expect(screen.getByTestId('chat-search-chip-archived')).toHaveTextContent('Archived37');
    expect(screen.getByTestId('chat-search-chip-archived')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('chat-search-chip-hidden')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByTestId('chat-search-chip-archived'));
    await settle();
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[1]![1].exclude).toEqual(['hidden', 'archived']);
    expect(screen.getByTestId('chat-search-chip-archived')).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    fireEvent.click(screen.getByTestId('chat-search-chip-hidden'));
    await settle();
    expect(search.mock.calls[2]![1].exclude).toEqual(['archived']);
  });

  it('keeps the previous rows, dimmed, until the next answer lands', async () => {
    const next = deferred<ChatSearchResponse>();
    search
      .mockResolvedValueOnce(response({ hits: [hit({ chatId: 'bus1' })] }))
      .mockReturnValueOnce(next.promise);
    renderSidebar();
    type('bus');
    await settle();
    expect(screen.getByTestId('chat-search-results')).not.toHaveClass('is-loading');
    type('tea');
    await settle();
    expect(hitIds()).toEqual(['bus1']);
    expect(screen.getByTestId('chat-search-results')).toHaveClass('is-loading');
    await act(async () => {
      next.resolve(response({ hits: [hit({ chatId: 'tea1' })] }));
      await Promise.resolve();
    });
    expect(hitIds()).toEqual(['tea1']);
    expect(screen.getByTestId('chat-search-results')).not.toHaveClass('is-loading');
  });

  it('aborts the request a newer query replaces, and renders only the newest answer', async () => {
    const first = deferred<ChatSearchResponse>();
    const second = deferred<ChatSearchResponse>();
    search.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderSidebar();
    type('bus');
    await settle();
    type('tea');
    await settle();
    expect(search.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(search.mock.calls[1]![1].signal.aborted).toBe(false);

    await act(async () => {
      second.resolve(response({ hits: [hit({ chatId: 'tea1' })] }));
      await Promise.resolve();
    });
    await act(async () => {
      first.resolve(response({ hits: [hit({ chatId: 'bus1' })] }));
      await Promise.resolve();
    });
    expect(hitIds()).toEqual(['tea1']);
  });

  it('holds a search while the link is down, calmly, and shows no error', async () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    search.mockReturnValue(new Promise(() => {}));
    renderSidebar();
    type('bus');
    await settle();
    expect(screen.getByTestId('chat-search-waiting')).toHaveTextContent(
      'Searches when you’re back online',
    );
    expect(screen.queryByTestId('chat-search-error')).toBeNull();
  });

  it('shows a failed search as a visible error row with the plain sentence', async () => {
    search.mockRejectedValue(new Error('HTTP 502'));
    renderSidebar();
    type('bus');
    await settle();
    expect(screen.getByTestId('chat-search-error')).toHaveTextContent(/^Search failed\s*Retry$/);
    expect(hitIds()).toEqual([]);

    search.mockResolvedValue(response());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(screen.queryByTestId('chat-search-error')).toBeNull();
  });

  it('zero hits says so, naming the query', async () => {
    search.mockResolvedValue(response());
    renderSidebar();
    type('  quokka ');
    await settle();
    expect(search.mock.calls[0]![0]).toBe('quokka');
    expect(screen.getByTestId('chat-search-empty')).toHaveTextContent('No chats match “quokka”.');
  });

  it('says so, once, while the server index is still catching up', async () => {
    search.mockResolvedValueOnce(
      response({ hits: [hit({})], indexing: { chatsDone: 3, chatsTotal: 10 } }),
    );
    search.mockResolvedValueOnce(response({ hits: [hit({})], indexing: null }));
    renderSidebar();
    type('bus');
    await settle();
    expect(screen.getByTestId('chat-search-indexing')).toHaveTextContent(
      'Still indexing: some messages not searched yet',
    );
    type('buss');
    await settle();
    expect(screen.queryByTestId('chat-search-indexing')).toBeNull();
  });

  it('draws highlights and meta, and a click opens the chat at the matched message', async () => {
    search.mockResolvedValue(
      response({
        hits: [
          hit({
            chatId: 'c9',
            name: 'Bus watch',
            nameHighlights: [[0, 3]],
            section: 'archived',
            messageMatches: 3,
            snippet: {
              text: 'the 57 bus is late',
              highlights: [[7, 10]],
              role: 'user',
              seq: 7,
              createdAt: Date.now() - 2 * 3_600_000,
            },
          }),
        ],
      }),
    );
    renderSidebar();
    type('bus');
    await settle();
    const row = screen.getByTestId('chat-search-hit');
    const marks = Array.from(row.querySelectorAll('mark')).map((m) => m.textContent);
    expect(marks).toEqual(['Bus', 'bus']);
    expect(row).toHaveTextContent('You: the 57 bus is late');
    expect(row.querySelector('.sr-when')).toHaveTextContent('3h');
    expect(row.querySelector('.sr-meta')).toHaveTextContent('bus · Archived · 3 matches');
    fireEvent.click(row);
    expect(shownPath()).toBe('/chats/c9?seq=7');
    // Pressing a result leaves the search as it was.
    expect(screen.getByTestId('chat-search')).toHaveValue('bus');
    expect(screen.getByTestId('chat-search-results')).toBeInTheDocument();
  });

  it('a hit without a message seq opens the chat plainly, and keeps the search', async () => {
    search.mockResolvedValue(response({ hits: [hit({ chatId: 'c3' })] }));
    renderSidebar();
    type('bus');
    await settle();
    fireEvent.click(screen.getByTestId('chat-search-hit'));
    expect(shownPath()).toBe('/chats/c3');
    expect(screen.getByTestId('chat-search')).toHaveValue('bus');
    expect(screen.getByTestId('chat-search-results')).toBeInTheDocument();
  });

  it('draws a full page of hits', async () => {
    const hits = Array.from({ length: 200 }, (_, i) => hit({ chatId: `h${i}` }));
    search.mockResolvedValue(response({ hits, total: 1000 }));
    renderSidebar();
    type('bus');
    await settle();
    expect(hitIds()).toHaveLength(200);
  });

  it('sorts by the key and direction picked, keeps it for the next query, and drops it on close', async () => {
    search.mockResolvedValue(response({ hits: [hit({ chatId: 'a' })] }));
    renderSidebar();
    type('bus');
    await settle();
    expect(search.mock.lastCall![1].sort).toEqual({ by: 'relevance', dir: 'desc' });
    fireEvent.click(screen.getByTestId('cq-sort-trigger'));
    expect(screen.queryByTestId('cq-dir-asc')).toBeNull();
    fireEvent.click(screen.getByTestId('cq-sort-updated'));
    fireEvent.click(screen.getByTestId('cq-dir-asc'));
    await settle();
    expect(search.mock.lastCall![1].sort).toEqual({ by: 'updated', dir: 'asc' });
    expect(screen.getByTestId('cq-sort-trigger')).toHaveTextContent('Updated, oldest');
    type('buses');
    await settle();
    expect(search.mock.lastCall![0]).toBe('buses');
    expect(search.mock.lastCall![1].sort).toEqual({ by: 'updated', dir: 'asc' });
    act(() => useUiStore.getState().closeSearch());
    expect(useUiStore.getState().searchSort.by).toBe('relevance');
  });

  it('Escape closes the field, clears the query and chips, and brings the chat list back', async () => {
    search.mockResolvedValue(response());
    useChatStore.getState().hydrate([chat({ chatId: 'c1', name: 'kept' })]);
    renderSidebar();
    type('bus');
    await settle();
    fireEvent.click(screen.getByTestId('chat-search-chip-hidden'));
    expect(screen.queryByTestId('chat-row-c1')).toBeNull();
    fireEvent.keyDown(screen.getByTestId('chat-search'), { key: 'Escape' });
    expect(screen.queryByTestId('chat-search')).toBeNull();
    expect(useUiStore.getState().searchQuery).toBe('');
    expect(useUiStore.getState().searchExclude).toBe(CHAT_SEARCH_DEFAULT_EXCLUDE);
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
    expect(screen.getByTestId('new-chat-fab')).toBeInTheDocument();
  });

  it('the × closes the field even with nothing typed', () => {
    useChatStore.getState().hydrate([chat({ chatId: 'c1', name: 'kept' })]);
    renderSidebar();
    fireEvent.click(screen.getByTestId('chat-search-clear'));
    expect(screen.queryByTestId('chat-search')).toBeNull();
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
  });
});
