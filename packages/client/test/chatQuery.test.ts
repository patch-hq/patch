// useChatQuery — spec/04 § Chat query: pages, stale answers, the text debounce and the refetch when
// chats moved. Plus the rows' headings.
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatQuery, ChatSummaryRow } from '@patch/wire';
import {
  QUERY_PAGE_SIZE,
  TEXT_DEBOUNCE_MS,
  useChatQuery,
  queryRow,
  withHeadings,
  type ChatQueryState,
  type QueryRow,
} from '../src/lib/chatQuery.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const queryChats = vi.fn();
const server = (id: string, extra: Partial<ChatSummaryRow> = {}) =>
  ({
    chatId: id,
    name: id,
    preview: null,
    hostId: 'h',
    permissionMode: 'auto',
    folder: '/p',
    status: 'archived',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 1,
    jobId: null,
    ...extra,
  }) as ChatSummaryRow;
const page = (ids: string[], total: number, next: string | null) => ({
  chats: ids.map((id) => server(id)),
  total,
  nextCursor: next,
});
const base: ChatQuery = { section: 'archived' };

let props: { query: ChatQuery; moved: number };
let state: ChatQueryState;
let root: ReturnType<typeof create>;
const Probe = (): null => {
  state = useChatQuery(props.query, { queryChats, moved: props.moved });
  return null;
};
const render = (next: Partial<typeof props> = {}): void => {
  props = { ...props, ...next };
  act(() => {
    if (root) root.update(createElement(Probe));
    else root = create(createElement(Probe));
  });
};
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const ids = () => state.rows.map((r) => r.chat.chatId);

beforeEach(() => {
  vi.useFakeTimers();
  queryChats.mockReset();
  props = { query: base, moved: 0 };
  root = undefined as never;
});
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.useRealTimers();
});

describe('useChatQuery', () => {
  it('loads a page, then the next on loadMore, and says when there is no more', async () => {
    queryChats
      .mockResolvedValueOnce(page(['a', 'b'], 3, 'c1'))
      .mockResolvedValueOnce(page(['c'], 3, null));
    render();
    expect(state.loading).toBe(true);
    await settle();
    expect(ids()).toEqual(['a', 'b']);
    expect([state.total, state.hasMore, state.loading]).toEqual([3, true, false]);
    expect(queryChats.mock.calls[0]![0]).toEqual({ query: base, limit: QUERY_PAGE_SIZE });
    act(() => state.loadMore());
    expect(state.loadingMore).toBe(true);
    act(() => state.loadMore());
    await settle();
    expect(ids()).toEqual(['a', 'b', 'c']);
    expect(queryChats.mock.calls[1]![0]).toMatchObject({ cursor: 'c1' });
    expect(state.hasMore).toBe(false);
    act(() => state.loadMore());
    expect(queryChats).toHaveBeenCalledTimes(2);
  });

  it('aborts a request for a query that has been replaced, and never shows its answer', async () => {
    const signals: AbortSignal[] = [];
    let resolveFirst!: (v: unknown) => void;
    queryChats
      .mockImplementationOnce((_req, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise((r) => (resolveFirst = r));
      })
      .mockResolvedValueOnce(page(['new'], 1, null));
    render();
    render({ query: { ...base, filters: { pinned: true } } });
    await settle();
    expect(ids()).toEqual(['new']);
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => resolveFirst(page(['stale'], 1, null)));
    expect(ids()).toEqual(['new']);
  });

  it('waits for the text to settle but sends a filter at once', async () => {
    queryChats.mockResolvedValue(page([], 0, null));
    render();
    await settle();
    expect(queryChats).toHaveBeenCalledTimes(1);

    render({ query: { ...base, filters: { pinned: true } } });
    await settle();
    expect(queryChats).toHaveBeenCalledTimes(2);

    render({ query: { ...base, filters: { pinned: true }, text: 'sync' } });
    await settle(TEXT_DEBOUNCE_MS - 1);
    expect(queryChats).toHaveBeenCalledTimes(2);
    await settle(2);
    expect(queryChats).toHaveBeenCalledTimes(3);
    expect(queryChats.mock.calls[2]![0].query.text).toBe('sync');
    expect(state.query.text).toBe('sync');
  });

  it('asks again for as many rows as it holds when chats moved, swapping them in whole', async () => {
    const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => `r${from + i}`);
    queryChats
      .mockResolvedValueOnce(page(many(0, QUERY_PAGE_SIZE), 101, 'c1'))
      .mockResolvedValueOnce(page(['last'], 101, null));
    render();
    await settle();
    act(() => state.loadMore());
    await settle();
    expect(state.rows).toHaveLength(QUERY_PAGE_SIZE + 1);

    queryChats.mockReset();
    queryChats
      .mockResolvedValueOnce(page(many(1, QUERY_PAGE_SIZE), 101, 'c2'))
      .mockResolvedValueOnce(page(['last'], 101, null));
    render({ moved: 1 });
    await settle();
    expect(ids()[0]).toBe('r1');
    expect(state.rows).toHaveLength(QUERY_PAGE_SIZE + 1);
    expect(queryChats.mock.calls[1]![0]).toMatchObject({ cursor: 'c2' });
  });

  it('surfaces a failure and keeps what it had; an abort is not one', async () => {
    queryChats.mockResolvedValueOnce(page(['a'], 1, null)).mockRejectedValueOnce(new Error('down'));
    render();
    await settle();
    render({ moved: 1 });
    await settle();
    expect(state.error).toBe('down');
    expect(ids()).toEqual(['a']);

    const aborted = new Error('x');
    aborted.name = 'AbortError';
    queryChats.mockRejectedValueOnce(aborted);
    render({ moved: 2 });
    await settle();
    expect(state.error).toBe('down');
  });
});

describe('failures', () => {
  it('a failed page says so, keeps the rows, and Retry asks for that page only', async () => {
    queryChats
      .mockResolvedValueOnce(page(['a', 'b'], 4, 'c1'))
      .mockRejectedValueOnce(new Error('down'));
    render();
    await settle();
    act(() => state.loadMore());
    await settle();
    expect(state.moreError).toBe('down');
    expect(ids()).toEqual(['a', 'b']);
    queryChats.mockClear();
    queryChats.mockResolvedValueOnce(page(['c', 'd'], 4, null));
    act(() => state.retry());
    expect(state.moreError).toBeNull();
    await settle();
    expect(queryChats).toHaveBeenCalledTimes(1);
    expect(queryChats.mock.calls[0]![0]).toMatchObject({ cursor: 'c1' });
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a failed refresh with rows held is not a failed page, and Retry asks for the pages held', async () => {
    queryChats.mockResolvedValueOnce(page(['a'], 1, null)).mockRejectedValueOnce(new Error('down'));
    render();
    await settle();
    render({ moved: 1 });
    await settle();
    expect(state.error).toBe('down');
    expect(state.moreError).toBeNull();
    queryChats.mockResolvedValueOnce(page(['a', 'z'], 2, null));
    act(() => state.retry());
    await settle();
    expect(ids()).toEqual(['a', 'z']);
    expect(state.error).toBeNull();
  });

  it('a new query never shows the last one’s failure while it loads', async () => {
    queryChats.mockRejectedValueOnce(new Error('down'));
    render();
    await settle();
    expect(state.error).toBe('down');
    queryChats.mockReturnValueOnce(new Promise(() => {}));
    render({ query: { section: 'hidden' } as ChatQuery });
    await settle();
    expect(state.loading).toBe(true);
    expect(state.error).toBeNull();
  });
});

describe('retry', () => {
  it('asks for the first page again when none came, and for the pages held when some did', async () => {
    queryChats.mockRejectedValueOnce(new Error('down'));
    render();
    await settle();
    expect(state.error).toBe('down');
    expect(state.total).toBeNull();
    queryChats.mockResolvedValueOnce(page(['a'], 1, null));
    act(() => state.retry());
    await settle();
    expect(state.error).toBeNull();
    expect(ids()).toEqual(['a']);
    queryChats.mockResolvedValueOnce(page(['a', 'b'], 2, null));
    act(() => state.retry());
    await settle();
    expect(ids()).toEqual(['a', 'b']);
  });
});

describe('queryRow', () => {
  it('carries the times a heading groups by, only when the server sent them', () => {
    expect(queryRow(server('a', { archivedAt: 5, deletedAt: 6 }))).toMatchObject({
      archivedAt: 5,
      deletedAt: 6,
    });
    expect('archivedAt' in queryRow(server('a'))).toBe(false);
  });
});

describe('withHeadings', () => {
  const row = (chatId: string, archivedAt: number): QueryRow => ({
    chat: { chatId, name: chatId, folder: '/p', lastUpdated: 0 } as QueryRow['chat'],
    archivedAt,
  });
  const at = (m: number, d: number): number => new Date(2026, m, d).getTime();
  const NOW = new Date(2026, 11, 9).getTime();

  it('puts a heading wherever the sort’s group changes', () => {
    const items = withHeadings(
      [row('a', at(11, 4)), row('b', at(11, 2)), row('c', at(10, 21))],
      'archivedAt',
      NOW,
    );
    expect(items.map((i) => ('head' in i ? i.label : i.row.chat.chatId))).toEqual([
      'December',
      'a',
      'b',
      'November',
      'c',
    ]);
  });

  it('heads rows with no value for the sort under one heading', () => {
    const none = { chat: row('a', 1).chat } as QueryRow;
    const items = withHeadings([none], 'archivedAt', NOW);
    expect(items).toHaveLength(2);
  });

  it('has none for a sort without groups', () => {
    expect(withHeadings([row('a', 1), row('b', 2)], 'messages', NOW)).toHaveLength(2);
  });
});
