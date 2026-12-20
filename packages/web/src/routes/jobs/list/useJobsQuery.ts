import { useQuery } from '@tanstack/react-query';
import { api } from '../../../api/rest.js';
import { loadCachedJobs, saveCachedJobs } from '@patch/client';
import type { ListJob } from './jobsView.js';

/** The one jobs request. It carries each job's latest run and live counts, so no row fetches its own. */
export function useJobsQuery() {
  return useQuery({
    queryKey: ['jobs'],
    queryFn: async () => {
      const r = (await api.listJobs()) as { jobs: ListJob[] };
      saveCachedJobs(r.jobs);
      return r;
    },
    // Paints the last answer at once; the mount still refetches and replaces it.
    initialData: () => {
      const jobs = loadCachedJobs<ListJob>();
      return jobs && { jobs };
    },
    initialDataUpdatedAt: 0,
    refetchInterval: 60_000,
  });
}
