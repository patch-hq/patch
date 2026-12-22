// Triage on the phone (spec/15 § Inbox, Reports and Triage): the oldest waiting
// chat in full (its open report, else its last message), a reply box, Send marks
// it read and its reports done and moves on; a late finisher joins the end.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderRN, findHost, byTestId, hasText, actAsync, flush } from './testUtils/render';
import TriageScreen from '../app/triage';
import {
  type ChatEventEntry,
  type ChatRow,
  isResident,
  useChatStore,
  useReportsStore,
} from '@patch/client';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { api } from '../src/api/rest';
import { seedChats } from '@patch/client/testing';

const sent = vi.hoisted(() => [] as { chatId: string; text: string }[]);
const replays = vi.hoisted(() => [] as string[]);
const marked = vi.hoisted(() => [] as string[][]);
vi.mock('../src/lib/readMark', () => ({
  markChatRead: (id: string) => marked.push([id]),
}));
vi.mock('../src/lib/outbox', () => ({
  sendMessage: (chatId: string, text: string) => {
    sent.push({ chatId, text });
    return 'local';
  },
}));
vi.mock('../src/api/rest', () => ({
  api: { markChatReportsDone: vi.fn(async () => ({ ids: [] })) },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    requestHistory: (id: string) => replays.push(id),
  }),
}));

const row = (chatId: string, name: string, lastUpdated: number): ChatRow =>
  ({
    chatId,
    hostId: 'd1',
    name,
    preview: null,
    statusKind: null,
    statusDeclared: null,
    todos: [],
    folder: '/w',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    disabled: false,
    lastUpdated,
    lastSeq: 5,
    lastMessageSeq: 5,
    readSeq: 1,
    pendingPermissions: [],
  }) as unknown as ChatRow;
const msg = (content: string): ChatEventEntry[] => [
  { kind: 'message', role: 'assistant', content, seq: 3 } as ChatEventEntry,
];

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
const get = (r: R, id: string) => findHost(r.root, byTestId(id));
const type = async (r: R, text: string) => {
  await actAsync(() => get(r, 'triage-input').props['onChangeText'](text));
};
const press = async (r: R, id: string) => {
  await actAsync(() => get(r, id).props['onPress']());
  await flush();
};

beforeEach(() => {
  sent.length = 0;
  replays.length = 0;
  marked.length = 0;
  useChatStore.getState()._reset();
  useReportsStore.getState()._reset();
  __resetRouterMock();
  vi.mocked(api.markChatReportsDone).mockClear();
  seedChats({ a: row('a', 'first chat', 10), b: row('b', 'second chat', 20) });
  useChatStore.setState({ timelines: { a: msg('Message from A'), b: msg('Message from B') } });
});
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

describe('Triage screen', () => {
  it('shows the oldest waiting chat in full and asks for its transcript', async () => {
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'triage-title'), 'first chat')).toBe(true);
    expect(hasText(get(r, 'triage-card'), 'Message from A')).toBe(true);
    expect(r.root.findAll((n) => n.props.testID === 'triage-count')).toHaveLength(0);
    expect(replays).toContain('a');
  });

  it('sends the reply, marks read, moves on; a late finisher goes last; ends empty', async () => {
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    await actAsync(() => {
      seedChats({ ...useChatStore.getState().chats, c: row('c', 'third chat', 30) });
      useChatStore.setState({
        timelines: { ...useChatStore.getState().timelines, c: msg('Message from C') },
      });
    });
    for (const name of ['second chat', 'third chat']) {
      await type(r, 'go ahead');
      await press(r, 'triage-send');
      expect(hasText(get(r, 'triage-title'), name)).toBe(true);
    }
    await type(r, 'last');
    await press(r, 'triage-send');
    expect(sent.map((s) => s.chatId)).toEqual(['a', 'b', 'c']);
    expect(marked).toEqual([['a'], ['b'], ['c']]);
    expect(get(r, 'triage-empty')).toBeTruthy();
  });

  it("shows the chat's open report in place of its last message; Send marks it done", async () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [
        { id: 'r1', chatId: 'a', title: 'Morning email', body: '3 to reply to', createdAt: 5 },
      ],
    });
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'triage-report-title'), 'Morning email')).toBe(true);
    expect(hasText(get(r, 'triage-card'), 'Message from A')).toBe(false);
    await type(r, 'thanks');
    await press(r, 'triage-send');
    expect(api.markChatReportsDone).toHaveBeenCalledWith('a');
    // The next chat has no report: replying to it touches no reports.
    await type(r, 'ok');
    await press(r, 'triage-send');
    expect(api.markChatReportsDone).toHaveBeenCalledTimes(1);
  });

  it('says so when marking the reports done fails', async () => {
    vi.mocked(api.markChatReportsDone).mockRejectedValueOnce(new Error('offline'));
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [{ id: 'r1', chatId: 'a', title: 'Morning email', body: 'x', createdAt: 5 }],
    });
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    await type(r, 'thanks');
    await press(r, 'triage-send');
    expect(hasText(get(r, 'triage-error'), 'Mark done failed for first chat: offline')).toBe(true);
  });

  it('Open chat in the header opens the current chat', async () => {
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    await press(r, 'triage-open-chat');
    expect(routerMock.push).toHaveBeenCalledWith('/chats/a');
  });

  it('opens the chat, so its transcript is held and not only cached', async () => {
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    expect(isResident('a')).toBe(true);
  });

  it('says Loading… until the transcript arrives, then that the agent has said nothing', async () => {
    useChatStore.setState({ timelines: { b: msg('Message from B') } });
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    expect(hasText(get(r, 'triage-loading'), 'Loading…')).toBe(true);
    await actAsync(() =>
      useChatStore.setState((st) => ({ timelines: { ...st.timelines, a: [] } })),
    );
    expect(hasText(get(r, 'triage-loading'), 'No message from the agent yet.')).toBe(true);
  });

  it('does not send an empty reply', async () => {
    const r = renderRN(<TriageScreen />);
    mounted.push(r);
    await flush();
    expect(get(r, 'triage-send').props['disabled']).toBe(true);
    expect(sent).toEqual([]);
  });
});
