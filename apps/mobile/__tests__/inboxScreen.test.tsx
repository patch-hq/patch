// The phone's Inbox and report screen (spec/15 § Inbox and reports).

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderRN, findHost, byTestId, hasText, actAsync, flush } from './testUtils/render';
import {
  ApiError,
  type ChatRow,
  useChatStore,
  usePreferencesStore,
  useReportsStore,
} from '@patch/client';
import { seedChats } from '@patch/client/testing';
import type { ReportView } from '@patch/wire';
import { routerMock, __resetRouterMock, __setLocalSearchParams } from './stubs/expo-router';
import { api } from '../src/api/rest';
import InboxScreen from '../app/inbox';
import { resetInboxSession } from '../src/lib/inboxState';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import ReportScreen from '../app/reports/[id]';

const marked = vi.hoisted(() => [] as string[]);
vi.mock('../src/lib/readMark', () => ({ markChatRead: (id: string) => marked.push(id) }));
vi.mock('../src/api/rest', () => ({
  api: {
    getReport: vi.fn(),
    settleDecision: vi.fn(),
  },
}));
// The store's own hide-at-once and restore-on-failure are tested in
// @patch/client; here the screen only has to hand Done to it.
const markDone = vi.fn(async (_id: string) => {});
const markChatDone = vi.fn(async (_id: string) => {});

// The composer has its own tests; here only what the Inbox does once it says a reply went.
const replies = vi.hoisted(() => ({}) as Record<string, () => void>);
vi.mock('../src/components/Composer', () => ({
  Composer: ({ chatId, onSent }: { chatId: string; onSent: () => void }) => {
    replies[chatId] = onSent;
    return null;
  },
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ requestHistory: () => {} }) }));
const answered = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'm1'));
vi.mock('@patch/client', async (orig) => ({
  ...(await orig<typeof import('@patch/client')>()),
  sendDecisionAnswer: answered,
}));

const row = (chatId: string, name: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId,
    hostId: 'd1',
    name,
    folder: '/w',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    disabled: false,
    lastUpdated: 1,
    lastSeq: 1,
    readSeq: 1,
    todos: [],
    pendingPermissions: [],
    ...over,
  }) as unknown as ChatRow;

/** Finished and unread: waiting on a reply. */
const waiting = (chatId: string, name: string, lastUpdated: number): ChatRow =>
  row(chatId, name, { lastUpdated, lastSeq: 5, lastMessageSeq: 5 });

const report = (id: string, chatId: string, createdAt: number): ReportView => ({
  id,
  chatId,
  title: `Report ${id}`,
  body: 'Body of ' + id,
  createdAt,
});

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const get = (r: R, id: string) => findHost(r.root, byTestId(id));
const has = (r: R, id: string) => r.root.findAll((n) => n.props.testID === id).length > 0;
const press = async (r: R, node: { props: Record<string, unknown> }) => {
  await actAsync(() => (node.props['onPress'] as () => void)());
  await flush();
};
function setInbox(on: boolean): void {
  const { preferences } = usePreferencesStore.getState();
  usePreferencesStore.setState({ preferences: { ...preferences, experimentalInbox: on } });
}

const titles = (r: R): string[] => [
  ...new Set(
    r.root.findAll((n) => n.props.testID === 'inbox-title').map((n) => String(n.props['children'])),
  ),
];
async function open(): Promise<R> {
  setInbox(true);
  const r = renderRN(<InboxScreen />);
  mounted.push(r);
  await flush();
  return r;
}
function seedMixed(): void {
  seedChats({
    c1: waiting('c1', 'Morning email', 30),
    c2: row('c2', 'Bug hunt'),
    c3: row('c3', 'Christmas shopping', {
      decisions: [{ id: 'd1', kind: 'yesno', title: 'Nuts OK?', createdAt: 20 }],
    } as Partial<ChatRow>),
  });
  useReportsStore.getState().apply({ type: 'reports.state', open: [report('r2', 'c2', 10)] });
}

beforeEach(() => {
  __clearAllMmkv();
  resetInboxSession();
  useUiStore.setState({ errors: [] });
  for (const k of Object.keys(replies)) delete replies[k];
  markChatDone.mockReset().mockResolvedValue(undefined);
  marked.length = 0;
  __resetRouterMock();
  useChatStore.getState()._reset();
  useReportsStore.getState()._reset();
  useReportsStore.setState({ markDone, markChatDone });
  markDone.mockReset().mockResolvedValue(undefined);
  vi.mocked(api.getReport).mockReset();
  seedChats({ c1: row('c1', 'Morning email'), c2: row('c2', 'Bug hunt') });
});
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

describe('Inbox screen', () => {
  it('is off unless the experimental switch is on', async () => {
    setInbox(false);
    const r = renderRN(<InboxScreen />);
    mounted.push(r);
    expect(has(r, 'inbox-off')).toBe(true);
  });

  it('is one list by age: a decision, a report and a finished chat, one at a time', async () => {
    seedMixed();
    const r = await open();
    expect(titles(r)).toEqual(['Bug hunt']);
    expect(hasText(get(r, 'inbox-count'), '1 of 3')).toBe(true);
    await press(r, get(r, 'inbox-next'));
    expect(titles(r)).toEqual(['Christmas shopping']);
    expect(hasText(get(r, 'decision-title'), 'Nuts OK?')).toBe(true);
    await press(r, get(r, 'inbox-next'));
    expect(titles(r)).toEqual(['Morning email']);
    // Opening the chat asks for its transcript; this is the answer.
    await actAsync(() =>
      useChatStore.setState({
        timelines: {
          c1: [{ kind: 'message', role: 'assistant', content: 'Message from c1', seq: 3 }],
        },
      } as never),
    );
    expect(hasText(get(r, 'inbox-message'), 'Message from c1')).toBe(true);
    expect(get(r, 'inbox-next').props['disabled']).toBe(true);
  });

  it('a card answers with its own field, through the one answer path, and Dismiss settles it', async () => {
    seedMixed();
    let t = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 1000));
    const r = await open();
    await press(r, get(r, 'inbox-next'));
    act(() => get(r, 'decision-text').props['onChangeText']('only the plain ones'));
    await press(r, get(r, 'decision-yes'));
    expect(answered).toHaveBeenCalledWith(
      'c3',
      expect.objectContaining({ id: 'd1' }),
      expect.objectContaining({ text: 'only the plain ones', picks: ['Yes'] }),
    );
    await press(r, get(r, 'decision-dismiss'));
    expect(api.settleDecision).toHaveBeenCalledWith('c3', 'd1', { action: 'dismiss' });
    vi.mocked(Date.now).mockRestore();
  });

  it('Nothing to add is off while its own field holds words', async () => {
    seedMixed();
    const r = await open();
    await press(r, get(r, 'inbox-next'));
    await actAsync(() =>
      useChatStore.getState().patchRow('c3', {
        decisions: [{ id: 'd1', kind: 'text', title: 'Anything else?', createdAt: 20 }],
      } as Partial<ChatRow>),
    );
    expect(get(r, 'decision-nothing').props['disabled']).toBe(false);
    act(() => get(r, 'decision-text').props['onChangeText']('one more thing'));
    expect(get(r, 'decision-nothing').props['disabled']).toBe(true);
  });

  it('hears of a question put, and of one settled elsewhere, while it is open', async () => {
    const r = await open();
    expect(has(r, 'inbox-empty')).toBe(true);
    const decisions = [{ id: 'd1', kind: 'yesno', title: 'Nuts OK?', createdAt: 20 }];
    await actAsync(() => useChatStore.getState().patchRow('c1', { decisions } as Partial<ChatRow>));
    expect(hasText(get(r, 'decision-title'), 'Nuts OK?')).toBe(true);
    await actAsync(() => useChatStore.getState().patchRow('c1', { decisions: [] }));
    expect(has(r, 'inbox-empty')).toBe(true);
  });

  it('All shows every item, and the choice is kept', async () => {
    seedMixed();
    const r = await open();
    await press(r, get(r, 'inbox-mode-all'));
    expect(titles(r)).toEqual(['Bug hunt', 'Christmas shopping', 'Morning email']);
    expect(hasText(get(r, 'inbox-count'), '3')).toBe(true);
    expect(has(r, 'inbox-next')).toBe(false);
    act(() => r.unmount());
    mounted.splice(0);
    expect(titles(await open())).toHaveLength(3);
  });

  it('a reply marks the chat read and its reports done, and moves on', async () => {
    seedMixed();
    const r = await open();
    await act(async () => replies['c2']!());
    expect(marked).toEqual(['c2']);
    expect(markChatDone).toHaveBeenCalledWith('c2');
    await actAsync(() => useReportsStore.getState().apply({ type: 'reports.state', open: [] }));
    expect(titles(r)).toEqual(['Christmas shopping']);
    expect(hasText(get(r, 'inbox-count'), '1 of 2')).toBe(true);
  });

  it('Mark read clears a card, and Open chat opens its chat', async () => {
    seedChats({ c1: waiting('c1', 'Morning email', 10) });
    const r = await open();
    await press(r, get(r, 'inbox-open-chat'));
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
    await press(r, get(r, 'inbox-mark-read'));
    expect(marked).toEqual(['c1']);
    expect(has(r, 'inbox-empty')).toBe(true);
    expect(has(r, 'inbox-count')).toBe(false);
  });

  it('says so when marking reports done fails', async () => {
    markChatDone.mockRejectedValueOnce(new Error('offline'));
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1', 'c1', 10)] });
    const r = await open();
    await press(r, get(r, 'inbox-mark-read'));
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(has(r, 'inbox-report-r1')).toBe(true);
  });

  it('shows a report whose chat is not on this phone, with nothing to reply in', async () => {
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1', 'far', 10)] });
    const r = await open();
    expect(titles(r)).toEqual(['Unknown chat']);
    expect(replies['far']).toBeUndefined();
    await press(r, get(r, 'inbox-mark-read'));
    expect(marked).toEqual([]);
    expect(markChatDone).toHaveBeenCalledWith('far');
  });

  it('keeps the card of a chat opened to read it', async () => {
    seedChats({ c1: waiting('c1', 'Morning email', 10) });
    const r = await open();
    act(() => r.unmount());
    mounted.splice(0);
    seedChats({ c1: { ...waiting('c1', 'Morning email', 10), readSeq: 5 } });
    expect(titles(await open())).toEqual(['Morning email']);
  });

  it('says Loading… until the transcript arrives', async () => {
    seedChats({ c1: waiting('c1', 'Morning email', 10) });
    useChatStore.setState({ timelines: {} });
    const r = await open();
    expect(hasText(get(r, 'not-loaded'), 'Loading…')).toBe(true);
  });

  it('says nothing is waiting, with no count and no toggle', async () => {
    const r = await open();
    expect(has(r, 'inbox-empty')).toBe(true);
    expect(has(r, 'inbox-count')).toBe(false);
    expect(has(r, 'inbox-mode')).toBe(false);
  });
});

describe('Report screen', () => {
  it('shows an open report from reports.state with Done, whatever the switches', async () => {
    setInbox(false);
    __setLocalSearchParams({ id: 'r1' });
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1', 'c1', 10)] });
    const r = renderRN(<ReportScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'report-title'), 'Report r1')).toBe(true);
    expect(has(r, 'report-done')).toBe(true);
    expect(api.getReport).not.toHaveBeenCalled();
  });

  it('asks the server for a report that is not open, and shows a done one without Done', async () => {
    __setLocalSearchParams({ id: 'r9' });
    vi.mocked(api.getReport).mockResolvedValue({ ...report('r9', 'c2', 5), doneAt: 6 } as never);
    const r = renderRN(<ReportScreen />);
    mounted.push(r);
    await flush();
    expect(api.getReport).toHaveBeenCalledWith('r9');
    expect(hasText(get(r, 'report-from'), 'Bug hunt')).toBe(true);
    expect(has(r, 'report-done')).toBe(false);
  });

  it('says an unknown report is gone', async () => {
    __setLocalSearchParams({ id: 'nope' });
    vi.mocked(api.getReport).mockRejectedValue(new ApiError(404, 'no report nope', {}));
    const r = renderRN(<ReportScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'report-gone'), 'This report is gone.')).toBe(true);
  });

  it('says so when the report cannot be loaded', async () => {
    __setLocalSearchParams({ id: 'r9' });
    vi.mocked(api.getReport).mockRejectedValue(new Error('offline'));
    const r = renderRN(<ReportScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'not-loaded'), 'offline')).toBe(true);
  });
});
