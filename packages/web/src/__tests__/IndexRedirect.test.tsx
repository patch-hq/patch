import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
import type { JSX } from 'react';
import { MemoryRouter, Routes, Route, useParams } from 'react-router-dom';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { IndexRedirect } from '../routes/IndexRedirect.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';

function makeRow(chatId: string, overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    chatId,
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name: null,
    folder: '/tmp',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: Date.now(),
    lastUserActivity: Date.now(),
    lastReadSeq: -1,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    lastSeq: 0,
    jobId: null,
    model: null,
    effort: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  useChatStore.setState({ chats: {} });
  useLayoutStore.setState({
    groups: useLayoutStore.getState().groups.map((g) => ({ ...g, chatId: null })),
  });
});

function renderAt(): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<IndexRedirect />} />
        <Route path="/chats/:chatId" element={<ChatProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

function ChatProbe(): JSX.Element {
  const { chatId } = useParams();
  return <div data-testid="chat-page">{chatId}</div>;
}

function setLast(chatId: string): void {
  const s = useLayoutStore.getState();
  useLayoutStore.setState({
    groups: s.groups.map((g) => (g.id === s.focusedGroupId ? { ...g, chatId } : g)),
  });
}

describe('IndexRedirect', () => {
  it('renders the no-chat empty state when there is no Manager chat', () => {
    useChatStore.setState({ chats: {} });
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<IndexRedirect />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('no-chat')).toBeTruthy();
    expect(screen.getByText('No chat open')).toBeTruthy();
  });

  it('redirects to /chats/<id> when the Manager chat exists', async () => {
    useChatStore.setState({
      chats: { [SPECIAL_THREAD_IDS.manager]: makeRow(SPECIAL_THREAD_IDS.manager) },
    });
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<IndexRedirect />} />
          <Route path="/chats/:chatId" element={<div data-testid="chat-page" />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('chat-page')).toBeTruthy();
    });
  });

  it('goes to the last chat when it is still in the sidebar', async () => {
    useChatStore.setState({
      chats: {
        [SPECIAL_THREAD_IDS.manager]: makeRow(SPECIAL_THREAD_IDS.manager),
        c1: makeRow('c1'),
      },
    });
    setLast('c1');
    renderAt();
    await waitFor(() => expect(screen.getByTestId('chat-page').textContent).toBe('c1'));
  });

  it.each([
    ['archived', { status: 'archived' as const }],
    ['snoozed', { snoozedUntil: Date.now() + 3_600_000 }],
  ])('falls back to Manager when the last chat is %s', async (_n, over) => {
    useChatStore.setState({
      chats: {
        [SPECIAL_THREAD_IDS.manager]: makeRow(SPECIAL_THREAD_IDS.manager),
        c1: makeRow('c1', over),
      },
    });
    setLast('c1');
    renderAt();
    await waitFor(() =>
      expect(screen.getByTestId('chat-page').textContent).toBe(SPECIAL_THREAD_IDS.manager),
    );
  });
});
