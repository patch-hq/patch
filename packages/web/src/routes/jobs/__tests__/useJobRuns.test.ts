import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../api/rest.js';
import { RUNS_PAGE } from '../model/runs.js';
import { useJobRuns } from '../useJobRuns.js';

vi.mock('../../../api/rest.js', () => ({ api: { jobRuns: vi.fn(), jobQueue: vi.fn() } }));
const jobRuns = vi.mocked(api.jobRuns);
const jobQueue = vi.mocked(api.jobQueue);

const queue = (chatIds: string[]) => ({
  concurrency: null,
  queued: [],
  inFlight: chatIds.map((chatId) => ({
    chatId,
    localId: chatId,
    startedAt: 1,
    trigger: 'cron' as const,
    actionType: 'spawn' as const,
    hostId: null,
  })),
});
const run = (ts: number, status: 'ok' | 'filter-rejected') => ({
  ts,
  jobId: 'j',
  status,
  trigger: 'cron' as const,
});

const wrapper = (qc: QueryClient) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: qc }, children);
  };
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('useJobRuns', () => {
  beforeEach(() => vi.resetAllMocks());

  it('shapes the history and queue into one view', async () => {
    jobRuns.mockResolvedValue({ runs: [run(2, 'ok'), run(1, 'filter-rejected')] });
    jobQueue.mockResolvedValue(queue(['c1']));
    const { result } = renderHook(() => useJobRuns('j'), { wrapper: wrapper(client()) });
    await waitFor(() => expect(result.current.view).not.toBeNull());
    expect(result.current.view!.live.map((f) => f.chatId)).toEqual(['c1']);
    expect(result.current.view!.history.map((r) => r.ts)).toEqual([2]);
    expect(result.current.view!.heldCount).toBe(1);
  });

  it('asks for a bigger page on show more', async () => {
    jobRuns.mockResolvedValue({ runs: [] });
    jobQueue.mockResolvedValue(queue([]));
    const { result } = renderHook(() => useJobRuns('j'), { wrapper: wrapper(client()) });
    await waitFor(() => expect(jobRuns).toHaveBeenCalledWith('j', RUNS_PAGE));
    act(() => result.current.showMore());
    await waitFor(() => expect(jobRuns).toHaveBeenCalledWith('j', RUNS_PAGE * 2));
  });

  it('refetches the history when a fire leaves the in-flight set', async () => {
    jobRuns.mockResolvedValue({ runs: [] });
    jobQueue.mockResolvedValue(queue(['c1']));
    const qc = client();
    renderHook(() => useJobRuns('j'), { wrapper: wrapper(qc) });
    await waitFor(() => expect(jobQueue).toHaveBeenCalled());
    await waitFor(() => expect(jobRuns).toHaveBeenCalledTimes(2));
    const before = jobRuns.mock.calls.length;
    jobQueue.mockResolvedValue(queue([]));
    await act(() => qc.invalidateQueries({ queryKey: ['job-queue', 'j'] }));
    await waitFor(() => expect(jobRuns.mock.calls.length).toBeGreaterThan(before));
  });
});
