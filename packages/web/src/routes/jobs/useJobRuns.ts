// The one source of a job's runs for the list and the runs tab. The server
// publishes no event for a job firing or finishing, so this polls: the queue
// (what is running now) quickly, the history slowly. A fire leaving the
// in-flight set means its run has just been logged, so that refetches the
// history at once instead of waiting out the interval.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoadView } from '@patch/client';
import { api } from '../../api/rest.js';
import { useAskAgain, useQueryView } from '../../lib/useQueryView.js';
import { RUNS_MAX, RUNS_PAGE, nextLimit, shapeRuns, type RunsView } from './model/runs.js';

export const QUEUE_POLL_MS = 5_000;
export const HISTORY_POLL_MS = 30_000;

export interface JobRuns {
  view: RunsView | null;
  error: Error | null;
  /** What the runs card draws until there are runs to show (spec/12 § Loading). */
  load: LoadView;
  retry(): void;
  showHeld: boolean;
  setShowHeld(on: boolean): void;
  showMore(): void;
}

/** `linked` is a run a link points at: it may be old or held, so open with all of it loaded and shown. */
export function useJobRuns(jobId: string, linked?: string): JobRuns {
  const qc = useQueryClient();
  const [limit, setLimit] = useState(linked === undefined ? RUNS_PAGE : RUNS_MAX);
  const [showHeld, setShowHeld] = useState(linked !== undefined);

  const queue = useQuery({
    queryKey: ['job-queue', jobId],
    queryFn: () => api.jobQueue(jobId),
    refetchInterval: QUEUE_POLL_MS,
  });
  const runs = useQuery({
    queryKey: ['job-runs', jobId, limit],
    queryFn: () => api.jobRuns(jobId, limit),
    refetchInterval: HISTORY_POLL_MS,
    // Growing the page re-runs the query; keep the old rows up meanwhile.
    placeholderData: keepPreviousData,
  });

  const inFlight = queue.data?.inFlight.map((f) => f.chatId).join() ?? null;
  useEffect(() => {
    // null is "not loaded yet", not "nothing running": no transition to read.
    if (inFlight !== null) void qc.invalidateQueries({ queryKey: ['job-runs', jobId] });
  }, [inFlight, jobId, qc]);

  const view = useMemo(
    () => (runs.data ? shapeRuns(runs.data.runs, queue.data, { limit, showHeld }) : null),
    [runs.data, queue.data, limit, showHeld],
  );
  const showMore = useCallback(() => setLimit(nextLimit), []);
  const error = (queue.error ?? runs.error) as Error | null;
  const askAgain = useAskAgain();
  const { view: load, retry } = useQueryView(
    { data: runs.data, isFetching: runs.isFetching, error },
    () => {
      askAgain(['job-queue', jobId]);
      askAgain(['job-runs', jobId, limit]);
    },
  );
  return { view, error, load, retry, showHeld, setShowHeld, showMore };
}
