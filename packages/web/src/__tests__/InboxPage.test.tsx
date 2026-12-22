// spec/14 § Inbox: decisions then open reports, Done marks a report done, the
// Done section loads a page at a time, and the page is off unless switched on.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  type ChatRow,
  api as clientApi,
  useChatStore,
  usePreferencesStore,
  useReportsStore,
} from '@patch/client';
import type { ReportView } from '@patch/wire';

vi.mock('../api/rest.js', () => ({
  api: {
    listDoneReports: vi.fn(),
  },
}));

// The store's own hide-at-once behaviour is tested in @patch/client; here the
// page only has to hand Done to it.
const readChats = vi.spyOn(clientApi, 'readChats');
const markDone = vi.fn(async (_id: string) => {});

import { api } from '../api/rest.js';
import { InboxPage } from '../components/InboxPage.js';

const report = (id: string, over: Partial<ReportView> = {}): ReportView => ({
  id,
  chatId: 'c1',
  title: `Report ${id}`,
  body: '3 need a reply:\n\n- Ruth\n- Plumber',
  createdAt: Date.now() - 60_000,
  ...over,
});

function setInbox(on: boolean): void {
  usePreferencesStore.setState({
    preferences: { ...usePreferencesStore.getState().preferences, experimentalInbox: on },
  } as Partial<ReturnType<typeof usePreferencesStore.getState>>);
}

afterEach(() => {
  cleanup();
  useReportsStore.getState()._reset();
  markDone.mockClear();
  vi.mocked(api.listDoneReports).mockReset();
});

function renderPage(): void {
  render(
    <MemoryRouter>
      <InboxPage />
    </MemoryRouter>,
  );
}

describe('InboxPage', () => {
  it('says it is off when the experimental switch is off', () => {
    setInbox(false);
    renderPage();
    expect(screen.getByTestId('inbox-off').textContent).toContain('Inbox is off');
  });

  it('draws open reports newest first, with markdown bodies and a count', () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [report('r2', { createdAt: 2 }), report('r1', { createdAt: 1 })],
    });
    renderPage();
    const cards = screen.getAllByTestId(/^inbox-report-/);
    expect(cards.map((c) => c.dataset['testid'])).toEqual(['inbox-report-r2', 'inbox-report-r1']);
    expect(cards[0]!.querySelectorAll('.md li')).toHaveLength(2);
    expect(screen.getByTestId('inbox-count').textContent).toBe('2 waiting');
  });

  it('lists open decision cards from every live chat, oldest first', () => {
    const chat = (chatId: string, over: Partial<ChatRow>): ChatRow =>
      ({ chatId, status: 'active', ...over }) as ChatRow;
    const ask = (id: string, title: string, createdAt: number) => ({
      id,
      kind: 'text' as const,
      title,
      createdAt,
    });
    useChatStore.setState({
      chats: {
        c1: chat('c1', { name: 'christmas', decisions: [ask('x', 'Newer', 20)] }),
        c2: chat('c2', { name: 'garden', decisions: [ask('y', 'Older', 10)] }),
        gone: chat('gone', { status: 'archived', decisions: [ask('z', 'Archived', 1)] }),
      },
    });
    renderPage();
    const deck = within(screen.getByTestId('inbox-decisions'));
    expect(deck.getByTestId('decision-title').textContent).toBe('Older');
    expect(deck.getByTestId('decision-chat').textContent).toBe('garden');
    expect(deck.getByTestId('decision-position').textContent).toBe('1 of 2');
    useChatStore.setState({ chats: {} });
  });

  it('Done hands the report to the store and marks the chat read', async () => {
    readChats.mockResolvedValue({ done: 1, skipped: [] } as never);
    useReportsStore.getState().apply({ type: 'reports.state', open: [report('r1')] });
    useReportsStore.setState({ markDone });
    renderPage();
    fireEvent.click(within(screen.getByTestId('inbox-report-r1')).getByTestId('report-done'));
    await waitFor(() => expect(markDone).toHaveBeenCalledWith('r1'));
    await waitFor(() => expect(readChats).toHaveBeenCalledWith(['c1'], expect.anything()));
  });

  it('shows a load error from the server', () => {
    useReportsStore.getState().apply({
      type: 'reports.state',
      open: [],
      loadError: 'Could not read 1 report',
    });
    renderPage();
    expect(screen.getByTestId('inbox-load-error').textContent).toBe('Could not read 1 report');
  });

  it('opens the Done section a page at a time', async () => {
    vi.mocked(api.listDoneReports)
      .mockResolvedValueOnce({ reports: [report('d1', { doneAt: 5 })], more: true })
      .mockResolvedValueOnce({ reports: [report('d2', { doneAt: 4 })], more: false });
    renderPage();
    fireEvent.click(screen.getByTestId('inbox-done-toggle'));
    await waitFor(() => expect(screen.getByTestId('inbox-done-d1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('inbox-done-more'));
    await waitFor(() => expect(screen.getByTestId('inbox-done-d2')).toBeTruthy());
    expect(screen.queryByTestId('inbox-done-more')).toBeNull();
  });

  it('says nothing is waiting once, with no zero count', () => {
    renderPage();
    expect(screen.getByTestId('inbox-empty').textContent).toBe('Nothing waiting.');
    expect(screen.queryByTestId('inbox-count')).toBeNull();
  });
});
