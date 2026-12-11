// useChatQuery — spec/04 § Chat query on the desktop: pages, stale answers,
// the text debounce and the refetch when chats moved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ChatQuery } from '@patch/wire';

const queryChats = vi.fn();
vi.mock('../api/rest.js', () => ({ api: { queryChats } }));

const { useChatQuery, QUERY_PAGE_SIZE, TEXT_DEBOUNCE_MS } = await import('../lib/useChatQuery.js');
const { announceChatsMoved } = await import('../lib/chatsMoved.js');

const server = (id: string) => ({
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
});
const page = (ids: string[], total: number, next: string | null) => ({
  chats: ids.map(server),
  total,
  nextCursor: next,
});
const base: ChatQuery = { section: 'archived' };

beforeEach(() => queryChats.mockReset());
afterEach(() => vi.useRealTimers());

describe('useChatQuery', () => {
  it('loads a page, then the next on loadMore, and says when there is no more', async () => {
    queryChats
      .mockResolvedValueOnce(page(['a', 'b'], 3, 'c1'))
      .mockResolvedValueOnce(page(['c'], 3, null));
    const { result } = renderHook(() => useChatQuery(base));
    await waitFor(() => expect(result.current.rows.map((r) => r.chat.chatId)).toEqual(['a', 'b']));
    expect(result.current.total).toBe(3);
    expect(result.current.hasMore).toBe(true);
    expect(queryChats.mock.calls[0]![0]).toEqual({ query: base, limit: QUERY_PAGE_SIZE });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(queryChats.mock.calls[1]![0]).toMatchObject({ cursor: 'c1' });
    expect(result.current.hasMore).toBe(false);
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
    const { result, rerender } = renderHook(({ q }) => useChatQuery(q), {
      initialProps: { q: base },
    });
    rerender({ q: { ...base, filters: { pinned: true } } });
    await waitFor(() => expect(result.current.rows.map((r) => r.chat.chatId)).toEqual(['new']));
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => resolveFirst(page(['stale'], 1, null)));
    expect(result.current.rows.map((r) => r.chat.chatId)).toEqual(['new']);
  });

  it('waits for the text to settle but sends a filter at once', async () => {
    vi.useFakeTimers();
    queryChats.mockResolvedValue(page([], 0, null));
    const { rerender } = renderHook(({ q }) => useChatQuery(q), { initialProps: { q: base } });
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(queryChats).toHaveBeenCalledTimes(1);

    rerender({ q: { ...base, filters: { pinned: true } } });
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(queryChats).toHaveBeenCalledTimes(2);

    rerender({ q: { ...base, filters: { pinned: true }, text: 'sync' } });
    await act(async () => void (await vi.advanceTimersByTimeAsync(TEXT_DEBOUNCE_MS - 1)));
    expect(queryChats).toHaveBeenCalledTimes(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(2)));
    expect(queryChats).toHaveBeenCalledTimes(3);
    expect(queryChats.mock.calls[2]![0].query.text).toBe('sync');
  });

  it('asks again for as many rows as it holds when chats moved, swapping them in whole', async () => {
    queryChats
      .mockResolvedValueOnce(page(['a', 'b'], 2, null))
      .mockResolvedValueOnce(page(['b'], 1, null));
    const { result } = renderHook(() => useChatQuery(base));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    act(() => announceChatsMoved());
    await waitFor(() => expect(result.current.rows.map((r) => r.chat.chatId)).toEqual(['b']));
    expect(result.current.total).toBe(1);
  });

  it('surfaces a failure and keeps what it had', async () => {
    queryChats.mockResolvedValueOnce(page(['a'], 1, null)).mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useChatQuery(base));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    act(() => announceChatsMoved());
    await waitFor(() => expect(result.current.error).toBe('down'));
    expect(result.current.rows).toHaveLength(1);
  });
});
