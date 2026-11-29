// The Archived and Hidden sections page their lists with ONE mechanism (spec/14
// § Sidebar item 6, same as web): a page when the section opens, the next only
// when the list is scrolled near its end. Nothing pulls a whole section, so the
// work the Chats tab does is bounded by the pages scrolled through, however many
// chats the account holds. The account here is the real shape: 7,156 hidden and
// 1,258 archived chats.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ReactTestRenderer } from 'react-test-renderer';
import { renderRN, actAsync, flushMicrotasks, actSync } from './testUtils/render';
import { useChatStore } from '../src/stores/chatStore';

const { listArchivedSpy, listHiddenSpy } = vi.hoisted(() => ({
  listArchivedSpy: vi.fn(),
  listHiddenSpy: vi.fn(),
}));
vi.mock('../src/api/rest', () => ({
  api: { listArchivedChats: listArchivedSpy, listHiddenChats: listHiddenSpy },
}));

import { useArchivedChats, useHiddenChats, SECTION_PAGE_SIZE } from '../src/lib/archivedChats';
import { useUiStore } from '../src/stores/uiStore';

const HIDDEN_TOTAL = 7156;
const ARCHIVED_TOTAL = 1258;

function entry(prefix: string, i: number, extra: object) {
  return {
    chatId: `${prefix}${i}`,
    name: `chat ${i}`,
    preview: null,
    hostId: 'h',
    permissionMode: 'default',
    folder: '/f',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1_000_000 - i,
    jobId: null,
    statusSummary: null,
    statusKind: null,
    ...extra,
  };
}

// A server that pages a list of `total` chats. The cursor is opaque to the
// client; this stub uses the last chat id it returned.
function serve(prefix: string, total: number, extra: object) {
  const all = Array.from({ length: total }, (_, i) => entry(prefix, i, extra));
  return (opts: { limit: number; cursor?: string }) => {
    const start =
      opts.cursor === undefined ? 0 : all.findIndex((c) => c.chatId === opts.cursor) + 1;
    const chats = all.slice(start, start + opts.limit);
    const last = chats[chats.length - 1];
    return Promise.resolve({
      chats,
      nextCursor: start + chats.length < all.length && last !== undefined ? last.chatId : null,
    });
  };
}

let loadMoreHidden: () => void = () => {};
let loadMoreArchived: () => void = () => {};
function Probe({ hidden, archived }: { hidden: boolean; archived: boolean }): null {
  loadMoreHidden = useHiddenChats(hidden).loadMore;
  loadMoreArchived = useArchivedChats(archived).loadMore;
  return null;
}

let mounted: ReactTestRenderer | null = null;
function mount(element: React.ReactElement): void {
  mounted = renderRN(element);
}

const count = () => Object.keys(useChatStore.getState().chats).length;

describe('Archived and Hidden section paging', () => {
  beforeEach(() => {
    listArchivedSpy
      .mockReset()
      .mockImplementation(serve('a', ARCHIVED_TOTAL, { status: 'archived' }));
    listHiddenSpy.mockReset().mockImplementation(serve('x', HIDDEN_TOTAL, { hidden: true }));
    useChatStore.setState({ chats: {} });
    useUiStore.setState({ errors: [] });
  });

  afterEach(() => {
    const m = mounted;
    mounted = null;
    if (m) actSync(() => m.unmount());
  });

  it('fetches one page of each section on open, never the whole list', async () => {
    mount(<Probe hidden archived />);
    await actAsync(flushMicrotasks);
    expect(listHiddenSpy).toHaveBeenCalledTimes(1);
    expect(listHiddenSpy).toHaveBeenCalledWith({ limit: SECTION_PAGE_SIZE });
    expect(listArchivedSpy).toHaveBeenCalledTimes(1);
    expect(count()).toBe(2 * SECTION_PAGE_SIZE);
  });

  it('fetches nothing for a section that is not wanted', async () => {
    mount(<Probe hidden={false} archived={false} />);
    await actAsync(flushMicrotasks);
    expect(listHiddenSpy).not.toHaveBeenCalled();
    expect(listArchivedSpy).not.toHaveBeenCalled();
  });

  it('loads the next hidden page on loadMore, one page at a time', async () => {
    mount(<Probe hidden archived={false} />);
    await actAsync(flushMicrotasks);
    for (let i = 0; i < 3; i++) {
      await actAsync(async () => {
        loadMoreHidden();
        await flushMicrotasks();
      });
    }
    expect(count()).toBe(4 * SECTION_PAGE_SIZE);
    expect(listHiddenSpy).toHaveBeenCalledTimes(4);
    expect(listArchivedSpy).not.toHaveBeenCalled();
  });

  it('pages archived the same way and stops at the end', async () => {
    mount(<Probe hidden={false} archived />);
    await actAsync(flushMicrotasks);
    const pages = Math.ceil(ARCHIVED_TOTAL / SECTION_PAGE_SIZE);
    for (let i = 0; i < pages + 2; i++) {
      await actAsync(async () => {
        loadMoreArchived();
        await flushMicrotasks();
      });
    }
    expect(count()).toBe(ARCHIVED_TOTAL);
    expect(listArchivedSpy).toHaveBeenCalledTimes(pages);
  });

  it('stops with an error, rather than starting over, when a page says nothing about the next', async () => {
    listHiddenSpy.mockResolvedValue({ chats: [entry('x', 0, { hidden: true })] });
    mount(<Probe hidden archived={false} />);
    await actAsync(async () => {
      await flushMicrotasks();
      await flushMicrotasks();
    });
    expect(listHiddenSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(useUiStore.getState().errors)).toContain(
      'the server said nothing about a next page',
    );
  });

  it('starts again from the first page when the roster is replaced', async () => {
    mount(<Probe hidden archived={false} />);
    await actAsync(flushMicrotasks);
    await actAsync(async () => {
      useChatStore.getState().hydrate([]);
      await flushMicrotasks();
    });
    expect(listHiddenSpy).toHaveBeenCalledTimes(2);
    expect(listHiddenSpy).toHaveBeenLastCalledWith({ limit: SECTION_PAGE_SIZE });
    expect(count()).toBe(SECTION_PAGE_SIZE);
  });
});
