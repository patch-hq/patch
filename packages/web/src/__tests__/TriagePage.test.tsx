import { api as sharedApi } from '@patch/client';
// spec/14 § Triage — every waiting chat as a card with the chat's own composer.
import { serverRead } from '@patch/client/testing';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  type ChatEventEntry,
  type ChatRow,
  useChatStore,
  usePresenceStore,
  usePreferencesStore,
  useReportsStore,
  isResident,
} from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { seedChats } from '@patch/client/testing';
import { openRef } from '../lib/open.js';
import { groupRefs } from './layoutFixtures.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { setActiveWs } from '../api/ws.js';
import { api } from '../api/rest.js';
import { HistoryLedger, DEFAULT_SHARED_SETTINGS } from '@patch/wire';

vi.mock('../api/rest.js', () => ({
  api: {
    skills: vi.fn(async () => ({ skills: [] })),
    checkHooks: vi.fn(async () => ({ decision: 'pass' as const, results: [] })),
    markChatReportsDone: vi.fn(async () => ({ ok: true })),
  },
}));

import { TriagePage, resetTriageSession } from '../components/TriagePage.js';

function row(chatId: string, name: string, lastUpdated: number, over: Partial<ChatRow> = {}) {
  return {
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
    ...over,
  } as unknown as ChatRow;
}
const msg = (content: string): ChatEventEntry[] => [
  { kind: 'message', role: 'assistant', content, seq: 3 } as ChatEventEntry,
];

const ws = { send: vi.fn(), requestHistory: vi.fn(), history: new HistoryLedger() };

function mount(): void {
  setActiveWs(ws as never);
  render(
    <MemoryRouter>
      <TriagePage ws={ws as never} />
    </MemoryRouter>,
  );
}

const cards = (): HTMLElement[] => screen.queryAllByTestId('triage-card');
const titles = (): string[] =>
  cards().map((c) => within(c).getByTestId('triage-title').textContent ?? '');
const inputOf = (card: HTMLElement): HTMLTextAreaElement =>
  within(card).getByTestId('composer-input') as HTMLTextAreaElement;
const sentInputs = (): { chatId: string; message: string }[] =>
  ws.send.mock.calls.map((c) => c[0]).filter((e) => e.type === 'chat.input');

async function reply(card: HTMLElement, text: string): Promise<void> {
  const input = inputOf(card);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.checkHooks).toHaveBeenCalled());
}

beforeEach(() => {
  vi.spyOn(sharedApi, 'readChats').mockResolvedValue({ done: 1, skipped: [] });
  localStorage.clear();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  resetTriageSession();
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTriage: true },
  });
  ws.send.mockClear();
  ws.requestHistory.mockClear();
  vi.mocked(api.checkHooks).mockClear();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.getState().setHostOnline('d1', true);
  setActiveWs(null);
  useChatStore.setState({
    chats: {
      a: row('a', 'first chat', 10),
      b: row('b', 'second chat', 20, {
        chatStatus: { state: 'waiting_for_user', since: 0 },
        readSeq: 5,
      }),
    },
    timelines: { a: msg('Message from **A**\n\n- one\n- two'), b: msg('Message from B') },
  });
});
afterEach(() => {
  cleanup();
  resetOutbox();
  useReportsStore.getState()._reset();
  vi.mocked(api.markChatReportsDone).mockClear();
});

describe('TriagePage', () => {
  it('shows every waiting chat at once, oldest first, each with its own composer', async () => {
    mount();
    expect(titles()).toEqual(['first chat', 'second chat']);
    expect(screen.queryByTestId('triage-count')).toBeNull();
    for (const c of cards()) expect(within(c).getByTestId('composer')).toBeTruthy();
    await waitFor(() => expect(ws.requestHistory).toHaveBeenCalledWith('a'));
    expect(ws.requestHistory).toHaveBeenCalledWith('b');
  });

  it('opens the chat of each card, so its transcript is held and not only cached', async () => {
    mount();
    await waitFor(() => expect(ws.requestHistory).toHaveBeenCalledWith('b'));
    expect(isResident('a')).toBe(true);
    expect(isResident('b')).toBe(true);
  });

  it('draws the message as the chat does: markdown inside the message classes', () => {
    mount();
    const body = within(cards()[0]!).getByTestId('triage-message');
    expect(body.classList.contains('msg')).toBe(true);
    expect(body.querySelector('.content.md strong')?.textContent).toBe('A');
    expect(body.querySelectorAll('.content.md li')).toHaveLength(2);
  });

  it('shows no reason chip and a minimal composer: no call, model or context controls', () => {
    mount();
    expect(screen.queryByTestId('triage-reason')).toBeNull();
    const composer = within(cards()[0]!).getByTestId('composer');
    expect(composer.classList.contains('is-minimal')).toBe(true);
    expect(composer.querySelector('.composer-settings')).toBeNull();
  });

  it("shows the chat's open report in place of its last message", () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [
        { id: 'r1', chatId: 'a', title: 'Morning email', body: '- Ruth\n- Plumber', createdAt: 5 },
      ],
    });
    mount();
    const report = within(cards()[0]!).getByTestId('triage-report');
    expect(report.querySelector('.report-title')?.textContent).toBe('Morning email');
    expect(report.querySelectorAll('.md li')).toHaveLength(2);
    expect(within(cards()[0]!).getByTestId('triage-message').textContent).not.toContain(
      'Message from',
    );
  });

  it('Mark read on a chat with an open report marks its reports done', async () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [{ id: 'r1', chatId: 'a', title: 'Morning email', body: 'x', createdAt: 5 }],
    });
    mount();
    fireEvent.click(within(cards()[0]!).getByTestId('triage-mark-read'));
    await waitFor(() => expect(api.markChatReportsDone).toHaveBeenCalledWith('a'));
  });

  it('a reply to a chat with no open report does not touch reports', async () => {
    mount();
    await reply(cards()[1]!, 'ok');
    await waitFor(() => expect(sentInputs()).toHaveLength(1));
    expect(api.markChatReportsDone).not.toHaveBeenCalled();
  });

  it('sends a reply through the chat send path and moves the cursor on', async () => {
    mount();
    await reply(cards()[0]!, 'do it');
    await waitFor(() => expect(titles()).toEqual(['second chat']));
    expect(sentInputs()).toEqual([expect.objectContaining({ chatId: 'a', message: 'do it' })]);
    expect(api.checkHooks).toHaveBeenCalledWith('a', 'do it', []);
    expect(document.activeElement).toBe(inputOf(cards()[0]!));
  });

  it('keeps the card when a hook blocks the reply', async () => {
    vi.mocked(api.checkHooks).mockResolvedValueOnce({
      decision: 'block',
      results: [{ hookId: 'h', hookName: 'No swearing', status: 'ok', decision: 'block' }],
    } as never);
    mount();
    await reply(cards()[0]!, 'blocked');
    await waitFor(() => expect(screen.getByTestId('hook-block-card')).toBeTruthy());
    expect(titles()).toEqual(['first chat', 'second chat']);
  });

  it('Mark read asks the server, clears the card without replying, and it stays cleared after a reload', async () => {
    mount();
    fireEvent.click(within(cards()[1]!).getByTestId('triage-mark-read'));
    await waitFor(() => expect(titles()).toEqual(['first chat']));
    await waitFor(() => expect(sharedApi.readChats).toHaveBeenCalledWith(['b'], expect.anything()));
    expect(ws.send).not.toHaveBeenCalled();
    cleanup();
    mount();
    expect(titles()).toEqual(['first chat']);
  });

  it('brings a handled chat back once it has new output', async () => {
    mount();
    fireEvent.click(within(cards()[0]!).getByTestId('triage-mark-read'));
    await waitFor(() => expect(titles()).toEqual(['second chat']));
    act(() => {
      const { chats } = useChatStore.getState();
      seedChats({
        ...chats,
        a: { ...chats['a']!, lastSeq: 9, lastMessageSeq: 9, lastUpdated: 30 },
      });
    });
    expect(titles()).toEqual(['second chat', 'first chat']);
  });

  it('keeps a card that gets read while it is on the page', () => {
    mount();
    act(() => serverRead('a'));
    expect(titles()).toEqual(['first chat', 'second chat']);
  });

  it('adds a chat that finishes later to the end, and says when nothing is left', async () => {
    mount();
    act(() => {
      seedChats({ ...useChatStore.getState().chats, c: row('c', 'third chat', 30) });
      useChatStore.setState((s) => ({ timelines: { ...s.timelines, c: msg('Message from C') } }));
    });
    expect(titles()).toEqual(['first chat', 'second chat', 'third chat']);
    for (const c of cards()) fireEvent.click(within(c).getByTestId('triage-mark-read'));
    await waitFor(() => expect(screen.getByTestId('triage-empty')).toBeTruthy());
    expect(screen.getByTestId('triage-empty').textContent).toBe('Nothing waiting.');
    expect(screen.queryByTestId('triage-count')).toBeNull();
  });

  it('opens the chat in place of the Triage page', () => {
    openRef({ kind: 'triage' });
    mount();
    fireEvent.click(within(cards()[0]!).getByTestId('triage-open'));
    expect(groupRefs().map((refs) => refs.map((r) => r.kind))).toEqual([['chat']]);
  });

  it('keeps the card when a slash command runs locally and nothing is sent', async () => {
    mount();
    const input = inputOf(cards()[0]!);
    fireEvent.change(input, { target: { value: '/clear' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {});
    expect(titles()).toEqual(['first chat', 'second chat']);
    expect(useChatStore.getState().chats['a']!.readSeq).toBe(1);
  });

  it('keeps the card and the text when there is no connection', async () => {
    render(
      <MemoryRouter>
        <TriagePage ws={null} />
      </MemoryRouter>,
    );
    const input = inputOf(cards()[0]!);
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(async () => {});
    expect(titles()).toEqual(['first chat', 'second chat']);
    expect(useChatStore.getState().chats['a']!.readSeq).toBe(1);
  });

  it('Send anyway after a hook block sends and clears the card', async () => {
    vi.mocked(api.checkHooks).mockResolvedValueOnce({
      decision: 'block',
      results: [{ hookId: 'h', hookName: 'Check', status: 'ok', decision: 'block' }],
    } as never);
    mount();
    await reply(cards()[0]!, 'please');
    fireEvent.click(await screen.findByTestId('hook-block-send-anyway'));
    expect(titles()).toEqual(['second chat']);
    await waitFor(() =>
      expect(sentInputs()).toEqual([expect.objectContaining({ chatId: 'a', message: 'please' })]),
    );
  });

  it('a card read while the page was away (opened on a phone) is still there on return', () => {
    mount();
    cleanup();
    act(() => serverRead('a'));
    mount();
    expect(titles()).toEqual(['first chat', 'second chat']);
  });

  it('says how to turn it on, and shows no cards, while the switch is off', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTriage: false },
    });
    mount();
    expect(screen.getByTestId('triage-off').textContent).toContain('Experimental features');
    expect(cards()).toHaveLength(0);
    expect(ws.requestHistory).not.toHaveBeenCalled();
  });
});
