// The phone's Inbox and report screen (spec/15 § Inbox, Reports and Triage).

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

beforeEach(() => {
  marked.length = 0;
  __resetRouterMock();
  useChatStore.getState()._reset();
  useReportsStore.getState()._reset();
  useReportsStore.setState({ markDone });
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

  it('lists decision cards naming their chat, then reports newest first, with a count', async () => {
    setInbox(true);
    seedChats({
      c1: row('c1', 'Morning email'),
      c2: row('c2', 'Bug hunt'),
      c3: row('c3', 'Christmas shopping', {
        decisions: [{ id: 'd1', kind: 'yesno', title: 'Nuts OK?', createdAt: 1 }],
      } as Partial<ChatRow>),
    });
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [report('r2', 'c2', 20), report('r1', 'c1', 10)],
    });
    const r = renderRN(<InboxScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'inbox-count'), '3 waiting')).toBe(true);
    expect(hasText(get(r, 'decision-chat'), 'Christmas shopping')).toBe(true);
    const ids = r.root
      .findAll((n) => typeof n.props.testID === 'string' && /^report-r\d$/.test(n.props.testID))
      .map((n) => n.props.testID);
    expect([...new Set(ids)]).toEqual(['report-r2', 'report-r1']);
    expect(hasText(get(r, 'report-r1'), 'Morning email')).toBe(true);
  });

  it('Done marks the report done and the chat read; Open chat opens the chat', async () => {
    setInbox(true);
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1', 'c1', 10)] });
    const r = renderRN(<InboxScreen />);
    mounted.push(r);
    await flush();
    await press(r, findHost(get(r, 'report-r1'), byTestId('report-open-chat')));
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
    await press(r, findHost(get(r, 'report-r1'), byTestId('report-done')));
    expect(markDone).toHaveBeenCalledWith('r1');
    expect(marked).toEqual(['c1']);
  });

  it('a failed Done says so on the report and leaves the chat unread', async () => {
    setInbox(true);
    markDone.mockRejectedValueOnce(new Error('offline'));
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1', 'c1', 10)] });
    const r = renderRN(<InboxScreen />);
    mounted.push(r);
    await flush();
    await press(r, findHost(get(r, 'report-r1'), byTestId('report-done')));
    await flush();
    expect(hasText(get(r, 'report-error'), 'Mark done failed: offline')).toBe(true);
    expect(marked).toEqual([]);
  });

  it('says nothing is waiting, with no count', async () => {
    setInbox(true);
    const r = renderRN(<InboxScreen />);
    mounted.push(r);
    expect(has(r, 'inbox-empty')).toBe(true);
    expect(has(r, 'inbox-count')).toBe(false);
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
    expect(hasText(get(r, 'report-load-error'), 'offline')).toBe(true);
  });
});
