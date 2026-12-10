// A job's runs and what it has in flight, shaped for display. There is no
// server push for job fires, so both are polled; the queue faster because a
// backlog read late cannot be watched draining.

import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { shapeRuns, type RunsView } from './model/runs.js';

const RUNS_POLL_MS = 30_000;
const QUEUE_POLL_MS = 5_000;

export function useJobRuns(
  jobId: string,
  { limit, showHeld }: { limit: number; showHeld: boolean },
): { view: RunsView | null; error: Error | null } {
  const runs = useQuery({
    queryKey: ['job-runs', jobId, limit],
    queryFn: () => api.jobRuns(jobId, limit),
    refetchInterval: RUNS_POLL_MS,
    // Growing the page re-runs the query; keep the old rows up meanwhile.
    placeholderData: keepPreviousData,
  });
  const queue = useQuery({
    queryKey: ['job-queue', jobId],
    queryFn: () => api.jobQueue(jobId),
    refetchInterval: QUEUE_POLL_MS,
  });
  const view = useMemo(
    () => (runs.data ? shapeRuns(runs.data.runs, queue.data, { limit, showHeld }) : null),
    [runs.data, queue.data, limit, showHeld],
  );
  return { view, error: (runs.error as Error | null) ?? (queue.error as Error | null) };
}
