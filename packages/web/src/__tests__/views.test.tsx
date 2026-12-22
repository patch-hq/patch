// Views in the web app (spec/14 § Views): the card in the chat, the pane, the
// marks, Send, and the pane following the agent's changes in place.

import { api as sharedApi } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useChatStore, type ViewJson } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { findTab } from '../model/select.js';
import { parseUrl, pathOf } from '../layout/tabKinds.js';
import { chat, single } from './layoutFixtures.js';
import { ViewCard } from '../components/ViewCard.js';
import { ViewPane } from '../components/ViewPane.js';

const view = (over: Partial<ViewJson> = {}): ViewJson => ({
  id: 'v1',
  chatId: 'c1',
  title: 'Which names?',
  template: 'review-list',
  rev: 1,
  data: {
    heading: 'Pick the ones you like',
    items: [
      { id: 'a', title: 'Alder', detail: 'a tree' },
      { id: 'b', title: 'Birch' },
    ],
  },
  marks: {},
  unsent: 0,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function wrap(ui: Parameters<typeof render>[0]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui as never}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useLayoutStore.getState().load(single([chat('c1')]));
  useChatStore.getState()._reset();
  useChatStore
    .getState()
    .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/x' } as never);
  useChatStore.getState().patchRow('c1', { name: 'Naming chat' });
});
afterEach(() => vi.restoreAllMocks());

describe('view ref', () => {
  it('has a path of its own that opens it again', () => {
    const ref = { kind: 'view', chatId: 'c1', viewId: 'v1' } as const;
    expect(pathOf(ref)).toBe('/chats/c1/views/v1');
    expect(parseUrl('/chats/c1/views/v1')).toEqual(ref);
    expect(parseUrl('/chats/c1/views')).toBeNull();
  });
});

describe('ViewCard', () => {
  it('names the view, counts items and marks to send, and opens it beside the chat', async () => {
    vi.spyOn(sharedApi, 'getView').mockResolvedValue(view({ unsent: 2 }));
    wrap(<ViewCard viewId="v1" title="Which names?" chatId="c1" />);
    await screen.findByText(/2 items · 2 to send/);
    fireEvent.click(screen.getByTestId('view-card-open'));
    expect(
      findTab(useLayoutStore.getState(), { kind: 'view', chatId: 'c1', viewId: 'v1' }),
    ).toBeDefined();
  });
  it('says so when the view is gone', async () => {
    vi.spyOn(sharedApi, 'getView').mockRejectedValue(new Error('no view "v1"'));
    wrap(<ViewCard viewId="v1" title="Which names?" chatId="c1" />);
    expect(await screen.findByTestId('view-card-error')).toHaveTextContent('no view "v1"');
    expect(screen.getByTestId('view-card-open')).toBeDisabled();
  });
});

describe('ViewPane', () => {
  it('draws the items and saves a verdict and a note', async () => {
    vi.spyOn(sharedApi, 'getView')
      .mockResolvedValueOnce(view())
      .mockResolvedValue(
        view({ unsent: 1, marks: { a: { verdict: 'yes', note: '', unsent: true, at: 2 } } }),
      );
    const mark = vi
      .spyOn(sharedApi, 'markView')
      .mockResolvedValue(
        view({ unsent: 1, marks: { a: { verdict: 'yes', note: '', unsent: true, at: 2 } } }),
      );
    wrap(<ViewPane viewId="v1" />);
    await screen.findByText('Alder');
    expect(screen.getByText('a tree')).toBeInTheDocument();
    expect(screen.getByTestId('view-send')).toBeDisabled();
    const first = screen.getAllByTestId('view-item')[0]!;
    fireEvent.click(within(first).getByTestId('view-yes'));
    await waitFor(() =>
      expect(mark).toHaveBeenCalledWith('v1', { itemId: 'a', verdict: 'yes' }, expect.anything()),
    );
    await screen.findByText('Send 1 to agent');
    expect(within(first).getByTestId('view-yes')).toHaveAttribute('aria-pressed', 'true');

    const note = within(screen.getAllByTestId('view-item')[1]!).getByTestId('view-note');
    fireEvent.focus(note);
    fireEvent.change(note, { target: { value: 'too plain' } });
    fireEvent.blur(note);
    await waitFor(() =>
      expect(mark).toHaveBeenCalledWith(
        'v1',
        { itemId: 'b', note: 'too plain' },
        expect.anything(),
      ),
    );
  });

  it('sends the marks to the agent', async () => {
    vi.spyOn(sharedApi, 'getView')
      .mockResolvedValueOnce(
        view({ unsent: 1, marks: { a: { verdict: 'no', note: '', unsent: true, at: 2 } } }),
      )
      .mockResolvedValue(
        view({ unsent: 0, marks: { a: { verdict: 'no', note: '', unsent: false, at: 2 } } }),
      );
    const send = vi.spyOn(sharedApi, 'sendView').mockResolvedValue({
      sent: 1,
      view: view({ unsent: 0, marks: { a: { verdict: 'no', note: '', unsent: false, at: 2 } } }),
    });
    wrap(<ViewPane viewId="v1" />);
    fireEvent.click(await screen.findByText('Send 1 to agent'));
    await waitFor(() => expect(send).toHaveBeenCalledWith('v1', expect.anything()));
    await screen.findByText('Nothing to send');
  });

  it('follows the agent in place and keeps a note being typed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.spyOn(sharedApi, 'getView').mockResolvedValue(view());
      const poll = vi.spyOn(sharedApi, 'pollView').mockResolvedValue(
        view({
          rev: 2,
          data: {
            items: [
              { id: 'a', title: 'Alder, renamed' },
              { id: 'b', title: 'Birch' },
              { id: 'c', title: 'Cedar' },
            ],
          },
        }),
      );
      wrap(<ViewPane viewId="v1" />);
      await screen.findByText('Alder');
      const note = within(screen.getAllByTestId('view-item')[1]!).getByTestId('view-note');
      fireEvent.focus(note);
      fireEvent.change(note, { target: { value: 'half typed' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      await screen.findByText('Cedar');
      expect(poll).toHaveBeenCalledWith('v1', 1);
      expect(screen.getByText('Alder, renamed')).toBeInTheDocument();
      expect(screen.getAllByTestId('view-note')[1]).toHaveValue('half typed');
      expect(screen.getByText('rev 2')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the view cannot be read', async () => {
    vi.spyOn(sharedApi, 'getView').mockRejectedValue(new Error('HTTP 404'));
    wrap(<ViewPane viewId="v1" />);
    expect(await screen.findByTestId('view-error')).toHaveTextContent('HTTP 404');
  });
});
