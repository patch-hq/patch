// The Hidden, Archived, Snoozed and Deleted screens (spec/15 ##
// Lifecycle screens): one screen over a chat query. The rows are the server's
// answer, never the chat store's, and the screen asks again when chats moved.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  actSync,
  actAsync,
  touchRows,
} from './testUtils/render';
import LifecycleScreen from '../app/lifecycle/[kind]';
import {
  QUERY_PAGE_SIZE,
  TEXT_DEBOUNCE_MS,
  outbox,
  useChatStore,
  usePresenceStore,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { __getLastAlert, __clearLastAlert, __pressBack } from './stubs/react-native';
import { toastText } from './helpers/errorTitle';
import { serveQuery, wireChat } from './helpers/chatQueryServer';

vi.mock('../src/lib/voiceNote', () => ({
  startVoiceNote: vi.fn(),
  releaseVoiceNoteIfHeld: vi.fn(),
}));
import { clearDeviceCopies } from '@patch/client';
import '../src/stores/pendingRows';
import { mockClientApi } from './testUtils/mockClientApi';
const { queryChatsSpy, bulkChatsSpy, hideChatSpy, archiveChatSpy } = vi.hoisted(() => ({
  queryChatsSpy: vi.fn(),
  bulkChatsSpy: vi.fn(),
  hideChatSpy: vi.fn(),
  archiveChatSpy: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../src/api/rest', async (orig) => ({
  ...(await orig<typeof import('../src/api/rest')>()),
  api: {
    queryChats: queryChatsSpy,
    bulkChats: bulkChatsSpy,
    hideChat: hideChatSpy,
  },
}));

let served: Record<string, unknown>[] = [];
const serve = (chats: Record<string, unknown>[]): void => {
  served = chats;
};

const screen = (kind: string): ReturnType<typeof renderRN> => {
  __setLocalSearchParams({ kind });
  return renderRN(<LifecycleScreen />);
};
const settle = (): Promise<void> => actAsync(async () => {});
const settleText = (): Promise<void> =>
  actAsync(() => new Promise((done) => setTimeout(done, TEXT_DEBOUNCE_MS + 50)));
const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  actSync(() => findHost(r.root, byTestId(id)).props.onPress());
const label = (r: ReturnType<typeof renderRN>, text: string): ReturnType<typeof findHost> =>
  findHost(r.root, (i) => i.props.accessibilityLabel === text);
const lastQuery = (): { query: Record<string, unknown>; limit: number; cursor?: string } =>
  queryChatsSpy.mock.lastCall![0];

beforeEach(() => {
  __clearAllMmkv();
  clearDeviceCopies();
  mockClientApi({
    hideChat: hideChatSpy,
    archiveChat: archiveChatSpy,
    listChatFolders: async () => ({
      folders: [{ folder: '/jobs', hostId: 'd1', lastUpdated: 1 }],
    }),
    listJobs: async () => ({
      jobs: [
        { id: 'j2', name: 'Parcels' },
        { id: 'j1', name: 'Morning bus' },
      ],
    }),
  });
  __clearLastAlert();
  served = [];
  queryChatsSpy.mockReset().mockImplementation((req) => serveQuery(() => served)(req));
  bulkChatsSpy.mockReset().mockResolvedValue({ done: 1, skipped: [] });
  hideChatSpy.mockReset().mockResolvedValue({ ok: true });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __resetRouterMock();
});

describe.each([
  ['hidden', 'Hidden', 'updated'],
  ['archived', 'Archived', 'archivedAt'],
  ['snoozed', 'Snoozed', 'snoozedUntil'],
  ['deleted', 'Deleted', 'deletedAt'],
] as const)('%s screen', (kind, title, sortBy) => {
  it("is titled, and asks for its section in the view's default order, one page", async () => {
    expect(queryChatsSpy).not.toHaveBeenCalled();
    const r = screen(kind);
    await settle();
    expect(hasText(r.root, title)).toBe(true);
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
    expect(lastQuery()).toMatchObject({
      query: { section: kind, sort: { by: sortBy } },
      limit: QUERY_PAGE_SIZE,
    });
  });

  it('lists what the server returns, drawn once, and writes none of it to the chat store', async () => {
    serve([wireChat('h1')]);
    const r = screen(kind);
    await settle();
    expect(
      findAllHost(r.root, (i) => i.props.accessibilityLabel === 'Open chat Chat h1'),
    ).toHaveLength(1);
    expect(useChatStore.getState().chats['h1']).toBeUndefined();
  });

  it('says so when there is nothing on it', async () => {
    const r = screen(kind);
    await settle();
    expect(findAllHost(r.root, byTestId('empty-state'))).toHaveLength(1);
  });

  it('a failed fetch raises a toast', async () => {
    queryChatsSpy.mockRejectedValue(new Error('boom'));
    screen(kind);
    await settle();
    expect(useUiStore.getState().errors.map((e) => toastText(e))).toContain(
      'Couldn’t load chats: boom',
    );
  });

  it('a failed first page says why with Retry, never an empty list, and Retry asks again', async () => {
    queryChatsSpy.mockRejectedValueOnce(new Error('boom'));
    const r = screen(kind);
    await settle();
    expect(findAllHost(r.root, byTestId('empty-state'))).toHaveLength(0);
    expect(hasText(r.root, 'boom')).toBe(true);
    queryChatsSpy.mockClear();
    press(r, 'not-loaded-retry');
    await settle();
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
  });

  it('back returns to the Chats tab', async () => {
    const r = screen(kind);
    routerMock.canGoBack.mockReturnValue(false);
    actSync(() => label(r, 'Back').props.onPress());
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });
});

describe('an unknown screen', () => {
  it('is an error, not an empty page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => screen('nope')).toThrow('unknown lifecycle screen: nope');
  });
});

describe('the list', () => {
  it('asks for the next page by its cursor only when scrolled near the end, and stops at the last', async () => {
    serve(Array.from({ length: 120 }, (_, i) => wireChat(`h${i}`)));
    const r = screen('hidden');
    await settle();
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
    const list = findHost(r.root, byTestId('lifecycle-list-hidden'));
    actSync(() => list.props.onEndReached());
    await settle();
    expect(lastQuery().cursor).toBe(String(QUERY_PAGE_SIZE));
    actSync(() => findHost(r.root, byTestId('lifecycle-list-hidden')).props.onEndReached());
    await settle();
    expect(queryChatsSpy).toHaveBeenCalledTimes(2);
    expect(hasText(r.root, 'Chat h119')).toBe(true);
  });

  it('a page that fails says so at the end of the rows held, and Retry asks for that page', async () => {
    serve(Array.from({ length: 120 }, (_, i) => wireChat(`h${i}`)));
    const r = screen('hidden');
    await settle();
    queryChatsSpy.mockRejectedValueOnce(new Error('page refused'));
    actSync(() => findHost(r.root, byTestId('lifecycle-list-hidden')).props.onEndReached());
    await settle();
    expect(hasText(r.root, 'Couldn’t load more chats: page refused')).toBe(true);
    expect(hasText(r.root, 'Chat h0')).toBe(true);
    queryChatsSpy.mockClear();
    queryChatsSpy.mockImplementation((req) => serveQuery(() => served)(req));
    press(r, 'not-loaded-retry');
    await settle();
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
    expect(lastQuery().cursor).toBe(String(QUERY_PAGE_SIZE));
    expect(hasText(r.root, 'Couldn’t load more chats: page refused')).toBe(false);
  });

  it('asks again for as many rows as it holds when chats moved, and swaps them in whole', async () => {
    serve(Array.from({ length: 120 }, (_, i) => wireChat(`h${i}`)));
    const r = screen('hidden');
    await settle();
    actSync(() => findHost(r.root, byTestId('lifecycle-list-hidden')).props.onEndReached());
    await settle();
    queryChatsSpy.mockClear();
    serve(served.slice(1));
    actSync(() => useChatStore.getState().hydrate([]));
    await settle();
    expect(queryChatsSpy.mock.calls.map((c) => c[0].cursor)).toEqual([
      undefined,
      String(QUERY_PAGE_SIZE),
    ]);
    expect(hasText(r.root, 'Chat h0')).toBe(false);
    expect(hasText(r.root, 'Chat h1')).toBe(true);
    expect(Object.keys(useChatStore.getState().chats)).toHaveLength(0);
  });

  it('drops the answer to a query that has been replaced', async () => {
    let release: (v: unknown) => void = () => undefined;
    queryChatsSpy.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    serve([wireChat('new')]);
    const r = screen('hidden');
    actSync(() => findHost(r.root, byTestId('lifecycle-search')).props.onChangeText('sync'));
    actSync(() => findHost(r.root, byTestId('lifecycle-search')).props.onSubmitEditing());
    await settle();
    release({ chats: [wireChat('old')], total: 1, nextCursor: null });
    await settle();
    expect(hasText(r.root, 'Chat new')).toBe(true);
    expect(hasText(r.root, 'Chat old')).toBe(false);
  });

  it('a Show from a row’s tray goes to the server, and the row leaves when the server says chats moved', async () => {
    serve([wireChat('h1', { hidden: true })]);
    const r = screen('hidden');
    await settle();
    touchRows(r.root);
    actSync(() =>
      findHost(
        findHost(r.root, byTestId('swipe-tray-left')),
        (i) => i.props.accessibilityLabel === 'Show chat',
      ).props.onPress(),
    );
    await settle();
    expect(hideChatSpy).toHaveBeenCalledWith('h1', false, expect.anything());
    serve([]);
    actSync(() => useChatStore.getState().hydrate([]));
    await settle();
    expect(hasText(r.root, 'Chat h1')).toBe(false);
  });
});

describe('search, filter and sort', () => {
  it('searches when submitted, and drops the text when cleared', async () => {
    const r = screen('archived');
    await settle();
    actSync(() => findHost(r.root, byTestId('lifecycle-search')).props.onChangeText('sync'));
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
    actSync(() => findHost(r.root, byTestId('lifecycle-search')).props.onSubmitEditing());
    await settleText();
    expect(lastQuery().query).toMatchObject({ section: 'archived', text: 'sync' });
    actSync(() => findHost(r.root, byTestId('lifecycle-search')).props.onChangeText(''));
    await settleText();
    expect(lastQuery().query).not.toHaveProperty('text');
  });

  it('the filter sheet offers the view’s filters, applies a choice at once, and the chip removes it', async () => {
    const r = screen('archived');
    await settle();
    press(r, 'lifecycle-filter');
    for (const key of ['folders', 'archivedAt', 'messages', 'pinned']) {
      expect(findAllHost(r.root, byTestId(`filter-${key}`))).toHaveLength(1);
    }
    press(r, 'filter-folders');
    await settle();
    press(r, 'option-/jobs');
    await settle();
    expect(lastQuery().query).toMatchObject({ filters: { folders: ['/jobs'] } });
    press(r, 'sheet-done');
    press(r, 'sheet-done');
    expect(hasText(findHost(r.root, byTestId('chip-folders')), 'Project: jobs')).toBe(true);
    press(r, 'chip-folders');
    await settle();
    expect(lastQuery().query).not.toHaveProperty('filters');
  });

  it('Hidden filters by a job, named on its chip, and by any job', async () => {
    const r = screen('hidden');
    await settle();
    press(r, 'lifecycle-filter');
    press(r, 'filter-automation');
    await settle();
    press(r, 'option-j1');
    await settle();
    expect(lastQuery().query).toMatchObject({ filters: { automation: { jobIds: ['j1'] } } });
    press(r, 'option-j2');
    await settle();
    expect(lastQuery().query).toMatchObject({ filters: { automation: { jobIds: ['j1', 'j2'] } } });
    press(r, 'option-any');
    await settle();
    expect(lastQuery().query).toMatchObject({ filters: { automation: 'any' } });
    press(r, 'option-j1');
    await settle();
    press(r, 'sheet-done');
    press(r, 'sheet-done');
    expect(hasText(findHost(r.root, byTestId('chip-automation')), 'Automation: Morning bus')).toBe(
      true,
    );
  });

  it('a time filter takes a quick pick; a count filter takes typed bounds', async () => {
    const r = screen('archived');
    await settle();
    press(r, 'lifecycle-filter');
    press(r, 'filter-archivedAt');
    press(r, 'pick-today');
    await settle();
    expect(lastQuery().query).toMatchObject({
      filters: { archivedAt: { from: new Date().setHours(0, 0, 0, 0) } },
    });
    press(r, 'sheet-done');
    press(r, 'filter-messages');
    actSync(() => findHost(r.root, byTestId('count-min')).props.onChangeText('5'));
    await settle();
    expect(lastQuery().query).toMatchObject({ filters: { messages: { min: 5 } } });
  });

  it('the sort sheet picks a key and a direction, and the line names the order and the count', async () => {
    serve([wireChat('a'), wireChat('b')]);
    const r = screen('archived');
    await settle();
    expect(
      hasText(findHost(r.root, byTestId('lifecycle-sort')), '2 chats · Archived, newest'),
    ).toBe(true);
    press(r, 'lifecycle-sort');
    press(r, 'sort-name');
    await settle();
    expect(lastQuery().query).toMatchObject({ sort: { by: 'name', dir: 'asc' } });
    press(r, 'sort-dir-desc');
    await settle();
    expect(lastQuery().query).toMatchObject({ sort: { by: 'name', dir: 'desc' } });
  });

  it('Snoozed lists by when each wakes, under its own headings', async () => {
    const day = (n: number): number => new Date().setHours(12, 0, 0, 0) + n * 86_400_000;
    serve([
      wireChat('a', { snoozedUntil: day(0) + 3_600_000 }),
      wireChat('b', { snoozedUntil: day(1) }),
      wireChat('c', { snoozedUntil: day(9) }),
    ]);
    const r = screen('snoozed');
    await settle();
    for (const head of ['Today', 'Tomorrow', 'Later']) {
      expect(
        findAllHost(r.root, (i) => i.props.accessibilityRole === 'header' && hasText(i, head)),
      ).toHaveLength(1);
    }
  });
});

describe('selecting', () => {
  const longPress = (r: ReturnType<typeof renderRN>, chatId: string): void =>
    actSync(() => label(r, `Open chat Chat ${chatId}`).props.onLongPress());
  const alertPress = (text: string): void =>
    actSync(() => __getLastAlert()!.buttons!.find((b) => b.text === text)!.onPress!());

  it('a long press starts it, a tap toggles a row, and Clear or back ends it', async () => {
    serve([wireChat('a'), wireChat('b')]);
    const r = screen('archived');
    await settle();
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
    longPress(r, 'a');
    expect(hasText(findHost(r.root, byTestId('selection-count')), '1 selected')).toBe(true);
    expect(findAllHost(r.root, byTestId('bulk-unarchive'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('bulk-delete'))).toHaveLength(1);
    actSync(() => label(r, 'Open chat Chat b').props.onPress());
    expect(hasText(findHost(r.root, byTestId('selection-count')), '2 selected')).toBe(true);
    expect(routerMock.push).not.toHaveBeenCalled();
    press(r, 'selection-clear');
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
    longPress(r, 'a');
    actSync(() => void __pressBack());
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
  });

  it('picked rows are a change each, with no confirmation', async () => {
    serve([wireChat('a'), wireChat('b')]);
    const r = screen('archived');
    await settle();
    longPress(r, 'b');
    press(r, 'bulk-unarchive');
    await settle();
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    expect(archiveChatSpy).toHaveBeenCalledWith('b', false, expect.anything());
    expect(__getLastAlert()).toBeNull();
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
  });

  it('picked rows are held offline and sent when the link is back', async () => {
    archiveChatSpy.mockReturnValue(new Promise(() => {}));
    usePresenceStore.setState({ connection: 'offline' });
    serve([wireChat('a'), wireChat('b')]);
    const r = screen('archived');
    await settle();
    longPress(r, 'b');
    press(r, 'bulk-unarchive');
    await settle();
    expect(outbox.list().map((e) => (e.kind === 'change' ? e.name : e.kind))).toEqual([
      'chat.archive',
    ]);
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    expect(__getLastAlert()).toBeNull();
  });

  it('a new query clears it', async () => {
    serve([wireChat('a')]);
    const r = screen('archived');
    await settle();
    longPress(r, 'a');
    press(r, 'lifecycle-sort');
    press(r, 'sort-name');
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
  });

  it('Select all selects the query: its count is confirmed and the target carries what was taken back out', async () => {
    serve(Array.from({ length: 120 }, (_, i) => wireChat(`h${i}`)));
    const r = screen('hidden');
    await settle();
    longPress(r, 'h0');
    press(r, 'select-all');
    expect(hasText(findHost(r.root, byTestId('selection-count')), '120 selected')).toBe(true);
    actSync(() => label(r, 'Open chat Chat h1').props.onPress());
    expect(hasText(findHost(r.root, byTestId('selection-count')), '119 selected')).toBe(true);
    press(r, 'bulk-archive');
    await settle(); // the archive first looks for open goals among the selection
    expect(__getLastAlert()!.title).toBe('Archive 119 chats?');
    expect(bulkChatsSpy).not.toHaveBeenCalled();
    alertPress('Archive');
    await settle();
    expect(bulkChatsSpy).toHaveBeenCalledWith({
      action: 'archive',
      target: {
        query: { section: 'hidden', sort: { by: 'updated', dir: 'desc' } },
        except: ['h1'],
        expectedTotal: 120,
      },
    });
  });

  it('cancelling the count does nothing; a changed list asks again with the new count', async () => {
    serve(Array.from({ length: 120 }, (_, i) => wireChat(`h${i}`)));
    const r = screen('hidden');
    await settle();
    longPress(r, 'h0');
    press(r, 'select-all');
    press(r, 'bulk-delete');
    alertPress('Cancel');
    await settle();
    expect(bulkChatsSpy).not.toHaveBeenCalled();

    const { ApiError } = await import('../src/api/rest');
    bulkChatsSpy.mockRejectedValueOnce(new ApiError(409, 'total_changed', { total: 118 }));
    press(r, 'bulk-delete');
    alertPress('Delete');
    await settle();
    expect(__getLastAlert()!.title).toBe('The list changed. Delete 118 chats?');
    alertPress('Delete');
    await settle();
    expect(bulkChatsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ expectedTotal: 118 }) }),
    );
  });

  it('Snoozed has no bulk actions: a long press keeps the row’s own sheet', async () => {
    serve([wireChat('a')]);
    const r = screen('snoozed');
    await settle();
    longPress(r, 'a');
    expect(findAllHost(r.root, byTestId('selection-bar'))).toHaveLength(0);
  });
});

describe('an account of ten thousand hidden chats', () => {
  it('fetches and draws one page, and selects every one without holding their ids', async () => {
    serve(Array.from({ length: 10_000 }, (_, i) => wireChat(`x${i}`)));
    const r = screen('hidden');
    await settle();
    expect(queryChatsSpy).toHaveBeenCalledTimes(1);
    expect(findAllHost(r.root, byTestId('chat-row-surface'))).toHaveLength(QUERY_PAGE_SIZE);
    actSync(() => label(r, 'Open chat Chat x0').props.onLongPress());
    press(r, 'select-all');
    expect(hasText(findHost(r.root, byTestId('selection-count')), '10,000 selected')).toBe(true);
  });
});
