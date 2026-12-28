// /lifecycle/:kind — a lifecycle view of the chat query (spec/14 § Lifecycle
// views): what it asks the server, how it groups, filters and sorts, and how it
// selects for a bulk action. The server's answers are stubbed.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LifecycleRoute } from '../routes/LifecycleRoute.js';
import { api as sharedApi, useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { api, ApiError } from '../api/rest.js';

const at = (y: number, m: number, d: number): number => new Date(y, m, d).getTime();

function chat(id: string, over: Record<string, unknown> = {}) {
  return {
    chatId: id,
    name: id,
    preview: null,
    hostId: 'd1',
    permissionMode: 'auto',
    folder: '/p/patch',
    status: 'archived',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 5,
    jobId: null,
    ...over,
  };
}

function answer(chats: unknown[], total = chats.length, nextCursor: string | null = null) {
  return { chats, total, nextCursor } as never;
}

function view(kind: string, project: { folder?: string; host?: string } = {}) {
  return (
    <MemoryRouter>
      <LifecycleRoute section={kind} {...project} />
    </MemoryRouter>
  );
}

function renderAt(kind: string): void {
  render(view(kind));
}

const lastQuery = () => vi.mocked(api.queryChats).mock.calls.at(-1)![0];

describe('LifecycleRoute', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.setState({ errors: [] });
    vi.spyOn(api, 'queryChats').mockResolvedValue(answer([]));
    vi.spyOn(api, 'bulkChats').mockResolvedValue({ done: 1, skipped: [] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('reports an unknown kind rather than rendering a blank page', () => {
    renderAt('bogus');
    expect(screen.getByTestId('lifecycle-route-error')).toHaveTextContent('bogus');
  });

  it('asks for its section in the view’s own order and says when it is empty', async () => {
    renderAt('archived');
    expect(screen.getByRole('heading', { name: 'Archived' })).toBeInTheDocument();
    await screen.findByTestId('lifecycle-route-empty');
    expect(lastQuery()).toEqual({
      query: { section: 'archived', sort: { by: 'archivedAt', dir: 'desc' } },
      limit: 100,
    });
  });

  it('draws the rows under a heading per month of the sort', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(
      answer([
        chat('a1', { archivedAt: at(2020, 11, 4) }),
        chat('a2', { archivedAt: at(2020, 11, 2) }),
        chat('a3', { archivedAt: at(2020, 10, 21) }),
      ]),
    );
    renderAt('archived');
    await screen.findByTestId('chat-row-a1');
    expect(screen.getAllByTestId('cq-group').map((g) => g.textContent)).toEqual([
      'December 2020',
      'November 2020',
    ]);
    expect(screen.getByTestId('cq-total')).toHaveTextContent('3 chats');
  });

  it('Snoozed opens in wake order, under Today, Tomorrow, Later', async () => {
    const day = (n: number): number => new Date().setHours(12, 0, 0, 0) + n * 86_400_000;
    vi.mocked(api.queryChats).mockResolvedValue(
      answer([
        chat('s1', { status: 'active', snoozedUntil: day(0) + 3_600_000 }),
        chat('s2', { status: 'active', snoozedUntil: day(1) }),
        chat('s3', { status: 'active', snoozedUntil: day(9) }),
      ]),
    );
    renderAt('snoozed');
    await screen.findByTestId('chat-row-s1');
    expect(lastQuery().query.sort).toEqual({ by: 'snoozedUntil', dir: 'asc' });
    expect(screen.getAllByTestId('cq-group').map((g) => g.textContent)).toEqual([
      'Today',
      'Tomorrow',
      'Later',
    ]);
    expect(screen.getByTestId('cq-sort-trigger')).toHaveTextContent('Wakes, soonest');
  });

  it('a filter becomes a chip in the query and removing the chip removes it', async () => {
    renderAt('archived');
    await screen.findByTestId('lifecycle-route-empty');
    fireEvent.click(screen.getByTestId('cq-filter-trigger'));
    fireEvent.click(screen.getByTestId('cq-filter-pinned'));
    fireEvent.click(screen.getByLabelText('Pinned'));
    await waitFor(() => expect(lastQuery().query.filters).toEqual({ pinned: true }));
    const chip = screen.getByTestId('cq-chip-pinned');
    expect(chip).toHaveTextContent('Pinned: Yes');
    fireEvent.click(chip);
    await waitFor(() => expect(lastQuery().query.filters).toBeUndefined());
  });

  it('Hidden filters by a job, named on its chip, and by any job', async () => {
    vi.spyOn(sharedApi, 'listJobs').mockResolvedValue({
      jobs: [
        { id: 'j2', name: 'Parcels' },
        { id: 'j1', name: 'Morning bus' },
      ],
    });
    renderAt('hidden');
    await screen.findByTestId('lifecycle-route-empty');
    fireEvent.click(screen.getByTestId('cq-filter-trigger'));
    fireEvent.click(screen.getByTestId('cq-filter-automation'));
    fireEvent.click(await screen.findByLabelText('Morning bus'));
    await waitFor(() =>
      expect(lastQuery().query.filters).toEqual({ automation: { jobIds: ['j1'] } }),
    );
    fireEvent.click(screen.getByLabelText('Parcels'));
    await waitFor(() =>
      expect(lastQuery().query.filters).toEqual({ automation: { jobIds: ['j1', 'j2'] } }),
    );
    expect(screen.getByTestId('cq-chip-automation')).toHaveTextContent(
      'Automation: Morning bus, Parcels',
    );
    fireEvent.click(screen.getByLabelText('From a job'));
    await waitFor(() => expect(lastQuery().query.filters).toEqual({ automation: 'any' }));
    expect(screen.getByLabelText('Morning bus')).not.toBeChecked();
  });

  it('sorting by another key asks for it, and its direction flips it', async () => {
    renderAt('archived');
    await screen.findByTestId('lifecycle-route-empty');
    fireEvent.click(screen.getByTestId('cq-sort-trigger'));
    fireEvent.click(screen.getByTestId('cq-sort-name'));
    await waitFor(() => expect(lastQuery().query.sort).toEqual({ by: 'name', dir: 'asc' }));
    fireEvent.click(screen.getByTestId('cq-dir-desc'));
    await waitFor(() => expect(lastQuery().query.sort).toEqual({ by: 'name', dir: 'desc' }));
  });

  it('Select all selects the query, deselecting two leaves the rest, and the bulk names the count', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(
      answer([chat('a1'), chat('a2'), chat('a3')], 214, 'next'),
    );
    renderAt('archived');
    await screen.findByTestId('chat-row-a1');
    fireEvent.click(screen.getAllByTestId('cq-check')[0]!);
    fireEvent.click(screen.getByTestId('cq-select-all'));
    expect(screen.getByTestId('cq-bulk-count')).toHaveTextContent('214 selected');
    fireEvent.click(screen.getAllByTestId('cq-check')[0]!);
    fireEvent.click(screen.getAllByTestId('cq-check')[1]!);
    expect(screen.getByTestId('cq-bulk-count')).toHaveTextContent('212 selected');
    fireEvent.click(screen.getByTestId('cq-bulk-unarchive'));
    await waitFor(() => expect(api.bulkChats).toHaveBeenCalledTimes(1));
    expect(api.bulkChats).toHaveBeenCalledWith({
      action: 'unarchive',
      target: {
        query: { section: 'archived', sort: { by: 'archivedAt', dir: 'desc' } },
        except: ['a1', 'a2'],
        expectedTotal: 214,
      },
    });
  });

  it('when the list changed under it, says the new count and acts only once asked again', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(answer([chat('a1'), chat('a2')], 2, 'next'));
    vi.mocked(api.bulkChats)
      .mockRejectedValueOnce(
        new ApiError(409, 'total_changed', { error: 'total_changed', total: 5 }),
      )
      .mockResolvedValueOnce({ done: 5, skipped: [] });
    renderAt('archived');
    await screen.findByTestId('chat-row-a1');
    fireEvent.click(screen.getAllByTestId('cq-check')[0]!);
    fireEvent.click(screen.getByTestId('cq-select-all'));
    fireEvent.click(screen.getByTestId('cq-bulk-delete'));
    await waitFor(() =>
      expect(screen.getByTestId('cq-bulk-count')).toHaveTextContent(
        'The list changed: 5 now selected',
      ),
    );
    expect(api.bulkChats).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('cq-bulk-delete'));
    await waitFor(() => expect(api.bulkChats).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.bulkChats).mock.calls[1]![0].target).toMatchObject({ expectedTotal: 5 });
  });

  it('Show from Hidden goes through the bulk route by id', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(
      answer([chat('h1', { status: 'active', hidden: true })]),
    );
    renderAt('hidden');
    await screen.findByTestId('chat-row-h1');
    fireEvent.click(screen.getByTestId('show-btn-h1'));
    await waitFor(() =>
      expect(api.bulkChats).toHaveBeenCalledWith({ action: 'show', target: { ids: ['h1'] } }),
    );
  });

  it('Snoozed has the toolbar but no selection', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(answer([chat('s1', { status: 'active' })]));
    renderAt('snoozed');
    await screen.findByTestId('chat-row-s1');
    expect(screen.getByTestId('cq-toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('cq-check')).toBeNull();
    expect(within(screen.getByTestId('cq-toolbar')).getByTestId('lifecycle-search')).toBeVisible();
  });

  it('opens filtered to the project its ref names, and follows the ref to another', async () => {
    const { rerender } = render(view('snoozed', { folder: '/p/a', host: 'h1' }));
    await waitFor(() =>
      expect(lastQuery().query).toMatchObject({ filters: { folders: ['/p/a'], hostIds: ['h1'] } }),
    );
    expect(screen.getByTestId('cq-chip-folders')).toBeInTheDocument();
    rerender(view('snoozed', { folder: '/p/b', host: 'h2' }));
    await waitFor(() =>
      expect(lastQuery().query).toMatchObject({ filters: { folders: ['/p/b'], hostIds: ['h2'] } }),
    );
  });

  it('names each row’s project', async () => {
    vi.mocked(api.queryChats).mockResolvedValue(answer([chat('a1', { folder: '/p/patch' })]));
    renderAt('archived');
    expect(await screen.findByTestId('chat-row-a1')).toHaveTextContent('patch');
  });

  it('a failed load says so', async () => {
    vi.mocked(api.queryChats).mockRejectedValue(new Error('offline'));
    renderAt('archived');
    expect(await screen.findByTestId('load-failed')).toHaveTextContent('offline');
    // A refusal is not also an empty list.
    expect(screen.queryByTestId('lifecycle-route-empty')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('a page that fails says so after the rows held, asks again only on Retry, and then for that page', async () => {
    vi.mocked(api.queryChats)
      .mockResolvedValueOnce(answer([chat('a1'), chat('a2')], 4, 'next'))
      .mockRejectedValueOnce(new Error('page refused'));
    renderAt('archived');
    expect(await screen.findByTestId('load-failed')).toHaveTextContent('page refused');
    expect(screen.getByTestId('chat-row-a1')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(api.queryChats).toHaveBeenCalledTimes(2);
    vi.mocked(api.queryChats).mockResolvedValueOnce(answer([chat('a3'), chat('a4')], 4, null));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('chat-row-a4')).toBeInTheDocument();
    expect(lastQuery()).toMatchObject({ cursor: 'next' });
    expect(screen.queryByTestId('load-failed')).toBeNull();
  });

  it('is loading, not empty, until the first answer', async () => {
    vi.mocked(api.queryChats).mockReturnValue(new Promise(() => {}));
    renderAt('archived');
    expect(await screen.findByTestId('load-loading')).toBeTruthy();
    expect(screen.queryByTestId('lifecycle-route-empty')).toBeNull();
  });
});
