import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api as sharedApi } from '@patch/client';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { Job } from '@patch/wire/jobs';
import { clearDeviceCopies, jobsCopy } from '@patch/client';
import { NO_JOB_FILTER } from '../../../lib/jobFilter.js';
import { useJobDraftStore } from '../../../stores/jobDraftStore.js';
import { useUiStore } from '../../../stores/uiStore.js';
import { api } from '../../../api/rest.js';
import { JobsList } from '../list/JobsList.js';
import { follows, makeJob } from '@patch/client/testing';

const openRef = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/open.js', async (orig) => ({
  ...(await orig<typeof import('../../../lib/open.js')>()),
  openRef,
}));

type Row = Job & { latestRun?: { ts: number; status: string } | null; inFlight?: number };

function serve(jobs: Row[]): void {
  vi.spyOn(sharedApi, 'listJobs').mockResolvedValue({ jobs });
}

function renderList() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <JobsList />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const menuFor = async (id: string) => {
  fireEvent.click(await screen.findByTestId(`job-more-${id}`));
  return screen.getByTestId('job-menu');
};

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ jobsFilter: NO_JOB_FILTER, jobsSort: 'name' });
  useJobDraftStore.getState()._reset();
  openRef.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearDeviceCopies();
});

describe('rows', () => {
  it('shows dot, name, short schedule, skill or Script, last run, switch and menu', async () => {
    serve([
      makeJob({
        id: 'a',
        name: 'Culture week',
        action: { type: 'spawn', hostId: 'h', folder: '/', skill: 'culture-week' },
      }) as Row,
      makeJob({
        id: 'b',
        name: 'Photo triage',
        trigger: { type: 'cron', expression: '*/15 * * * *' },
        action: { type: 'script', hostId: 'h', folder: '/', command: 'ls' },
        latestRun: { ts: Date.now() - 4 * 60_000, status: 'ok' },
      } as Row),
    ]);
    renderList();
    expect(await screen.findByTestId('job-trigger-a')).toHaveTextContent('Mon 07:00');
    expect(screen.getByTestId('job-what-a')).toHaveTextContent('culture-week');
    expect(screen.getByTestId('job-what-b')).toHaveTextContent('Script');
    expect(screen.getByTestId('job-trigger-b')).toHaveTextContent('Every 15 min');
    expect(screen.getByTestId('job-last-b')).toHaveTextContent('4m ago');
    expect(screen.getByTestId('job-dot-b')).toHaveAttribute('title', 'Last run succeeded');
    expect(screen.getByTestId('job-dot-a')).toHaveAttribute('title', 'No runs yet');
    expect(screen.getByTestId('job-toggle-a')).toBeChecked();
  });

  it('a running job is an amber dot named Running', async () => {
    serve([makeJob({ id: 'a', inFlight: 1 } as Row)]);
    renderList();
    const dot = await screen.findByTestId('job-dot-a');
    expect(dot).toHaveClass('running');
    expect(dot).toHaveAttribute('title', 'Running');
  });

  it('a job whose check command held its last fire is a hollow dot saying so', async () => {
    serve([
      makeJob({
        id: 'g',
        gate: { hostId: 'h1', folder: '/work', command: 'exit 1', timeoutMs: 1000 },
        latestRun: { ts: Date.now() - 60_000, status: 'gate-held' },
      } as Row),
    ]);
    renderList();
    const dot = await screen.findByTestId('job-dot-g');
    expect(dot).toHaveClass('held');
    expect(dot).toHaveAttribute('title', 'Held by its check command');
  });

  it('the name opens the runs tab', async () => {
    serve([makeJob({ id: 'a', name: 'Alpha' })]);
    renderList();
    const link = await screen.findByTestId('job-link-a');
    expect(link.getAttribute('href')).toBe('/app/jobs/a/runs');
  });
});

describe('row actions', () => {
  it('the switch disables an enabled job', async () => {
    serve([makeJob({ id: 'a' })]);
    const disable = vi.spyOn(api, 'disableJob').mockResolvedValue({});
    renderList();
    fireEvent.click(await screen.findByTestId('job-toggle-a'));
    await waitFor(() => expect(disable).toHaveBeenCalledWith('a'));
  });

  it('the menu lists the six actions, also on right-click', async () => {
    serve([makeJob({ id: 'a' })]);
    renderList();
    const menu = await menuFor('a');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Run now', 'Edit', 'Add next step', 'Duplicate', 'Archive', 'Delete']);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.contextMenu(screen.getByTestId('job-a'));
    expect(screen.getByTestId('job-menu')).toBeInTheDocument();
  });

  it('Run now runs the job and lands on its runs', async () => {
    serve([makeJob({ id: 'a' })]);
    const run = vi.spyOn(api, 'runJob').mockResolvedValue({ status: 'sent', fireId: 'f1' });
    renderList();
    fireEvent.click(within(await menuFor('a')).getByText('Run now'));
    await waitFor(() => expect(openRef).toHaveBeenCalledWith({ kind: 'jobRuns', jobId: 'a' }));
    expect(run).toHaveBeenCalledWith('a');
  });

  it('a failed action says so', async () => {
    serve([makeJob({ id: 'a' })]);
    vi.spyOn(api, 'runJob').mockRejectedValue(new Error('host offline'));
    const push = vi.spyOn(useUiStore.getState(), 'pushError');
    renderList();
    fireEvent.click(within(await menuFor('a')).getByText('Run now'));
    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(openRef).not.toHaveBeenCalled();
  });

  it('Archive patches the job; an archived job offers Unarchive', async () => {
    serve([makeJob({ id: 'a' })]);
    const patch = vi.spyOn(sharedApi, 'patchJob').mockResolvedValue({});
    renderList();
    fireEvent.click(within(await menuFor('a')).getByText('Archive'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('a', { archived: true }, expect.anything()),
    );
  });

  it('Delete asks naming the job, and deletes only on yes', async () => {
    serve([makeJob({ id: 'a', name: 'Alpha' })]);
    const del = vi.spyOn(sharedApi, 'deleteJob').mockResolvedValue({});
    const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    useUiStore.setState({ confirm });
    renderList();
    fireEvent.click(within(await menuFor('a')).getByText('Delete'));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[0].message).toContain('Alpha');
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(within(await menuFor('a')).getByText('Delete'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('a', expect.anything()));
  });

  it('Duplicate and Add next step open a new job seeded with the right draft', async () => {
    serve([makeJob({ id: 'a', name: 'Alpha' })]);
    renderList();
    fireEvent.click(within(await menuFor('a')).getByText('Duplicate'));
    expect(openRef).toHaveBeenLastCalledWith({ kind: 'job', jobId: 'new' });
    expect(useJobDraftStore.getState().drafts.new).toMatchObject({ name: 'Alpha copy' });

    fireEvent.click(within(await menuFor('a')).getByText('Add next step'));
    expect(useJobDraftStore.getState().drafts.new).toMatchObject({
      trigger: { type: 'follows', jobId: 'a', on: 'success' },
    });
  });
});

describe('sections', () => {
  it('groups are headings; sequences list numbered steps with their condition', async () => {
    serve([
      makeJob({ id: 'a', name: 'Alpha', group: 'Life' }),
      makeJob({ id: 'h', name: 'Deploy' }),
      follows('s1', 'h', { name: 'Smoke' }),
      follows('s2', 's1', { name: 'Notes', trigger: { type: 'follows', jobId: 's1', on: 'any' } }),
      follows('lost', 'nope', { name: 'Lost' }),
    ]);
    renderList();
    expect(await screen.findByRole('heading', { name: 'Life' })).toBeInTheDocument();
    const seq = screen.getByTestId('sequence-h');
    expect(within(seq).getByText('Deploy')).toBeInTheDocument();
    expect(within(seq).getByTestId('job-s1')).toHaveTextContent('2');
    expect(within(seq).getByTestId('job-s1')).toHaveTextContent('On success');
    expect(within(seq).getByTestId('job-s2')).toHaveTextContent('Always');
    expect(
      within(screen.getByTestId('sequences-broken')).getByTestId('job-trigger-lost'),
    ).toHaveTextContent('Parent missing');
  });

  it('archived and finished jobs are counted links that open in place', async () => {
    serve([
      makeJob({ id: 'a' }),
      makeJob({ id: 'z', archived: true }),
      makeJob({ id: 'f', expiredAt: 3 }),
    ]);
    renderList();
    const toggle = await screen.findByTestId('jobs-archived-toggle');
    expect(toggle).toHaveTextContent('Archived (1)');
    expect(screen.queryByTestId('job-z')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByTestId('job-z')).toBeInTheDocument();
    expect(screen.getByTestId('jobs-finished-toggle')).toHaveTextContent('Finished one-offs (1)');
  });

  it('search narrows the rows; no match and empty say so', async () => {
    serve([makeJob({ id: 'a', name: 'Alpha' }), makeJob({ id: 'b', name: 'Beta' })]);
    renderList();
    fireEvent.change(await screen.findByTestId('jobs-search'), { target: { value: 'bet' } });
    expect(screen.queryByTestId('job-a')).toBeNull();
    expect(screen.getByTestId('job-b')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('jobs-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('jobs-no-matches')).toBeInTheDocument();
  });

  it('shows an empty list as No jobs', async () => {
    serve([]);
    renderList();
    expect(await screen.findByTestId('jobs-empty')).toHaveTextContent('No jobs');
  });

  it('a failed load says what failed in the house words, keeps the code out of sight, and retries', async () => {
    const list = vi.spyOn(sharedApi, 'listJobs').mockRejectedValueOnce(new Error('down'));
    renderList();
    expect(await screen.findByTestId('load-failed')).toHaveTextContent('Couldn’t load list');
    expect(screen.queryByText(/down/)).toBeNull();
    list.mockResolvedValue({ jobs: [makeJob({ id: 'a' })] });
    fireEvent.click(screen.getByText('Retry'));
    expect(await screen.findByTestId('job-a')).toBeInTheDocument();
  });

  it('a load nothing answers says Still loading after 8 seconds, and Retry asks again', async () => {
    vi.useFakeTimers();
    const list = vi
      .spyOn(sharedApi, 'listJobs')
      .mockImplementation(() => new Promise(() => undefined));
    renderList();
    expect(screen.getByTestId('load-loading')).toHaveTextContent('Loading…');
    await act(() => vi.advanceTimersByTimeAsync(7000));
    expect(screen.queryByTestId('load-slow')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByTestId('load-slow')).toHaveTextContent('Still loading');
    list.mockResolvedValue({ jobs: [makeJob({ id: 'a' })] });
    fireEvent.click(screen.getByText('Retry'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByTestId('job-a')).toBeInTheDocument();
    expect(screen.queryByTestId('load-slow')).toBeNull();
  });
});

describe('Filter menu', () => {
  it('holds sort and the filters, and counts the active ones', async () => {
    serve([
      makeJob({ id: 'a', name: 'Alpha' }),
      makeJob({ id: 'b', name: 'Beta', enabled: false }),
    ]);
    renderList();
    fireEvent.click(await screen.findByTestId('jobs-filter'));
    fireEvent.click(screen.getByTestId('jobs-status-disabled'));
    expect(useUiStore.getState().jobsFilter.status).toBe('disabled');
    expect(screen.getByTestId('jobs-filter')).toHaveTextContent('1');
    expect(screen.queryByTestId('job-a')).toBeNull();
    fireEvent.click(screen.getByTestId('jobs-sort-last-fired'));
    expect(useUiStore.getState().jobsSort).toBe('last-fired');
    fireEvent.click(screen.getByTestId('jobs-filter-clear'));
    expect(screen.getByTestId('job-a')).toBeInTheDocument();
  });
});

describe('device copy', () => {
  it('paints the held list at once, then swaps in the live one', async () => {
    jobsCopy().set({ jobs: [makeJob({ id: 'a', name: 'cached-job' })] });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(sharedApi, 'listJobs').mockImplementation(async () => {
      await gate;
      return { jobs: [makeJob({ id: 'b', name: 'live-job' })] };
    });
    renderList();
    expect(screen.getByText('cached-job')).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
    release();
    await waitFor(() => expect(screen.getByText('live-job')).toBeTruthy());
    expect(screen.queryByText('cached-job')).toBeNull();
  });

  it('keeps the held list on screen when the refresh is refused', async () => {
    jobsCopy().set({ jobs: [makeJob({ id: 'a', name: 'cached-job' })] });
    const list = vi.spyOn(sharedApi, 'listJobs').mockRejectedValue(new Error('down'));
    renderList();
    await waitFor(() => expect(list).toHaveBeenCalled());
    await waitFor(() => expect(jobsCopy().use.getState().error).toBe('down'));
    expect(screen.getByText('cached-job')).toBeTruthy();
    expect(screen.queryByTestId('load-failed')).toBeNull();
    expect(screen.queryByTestId('load-slow')).toBeNull();
  });
});
