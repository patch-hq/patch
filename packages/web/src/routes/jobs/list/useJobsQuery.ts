import { useJobs } from '../../../lib/jobs.js';
import type { ListJob } from './jobsView.js';

/** The one jobs list. It carries each job's latest run and live counts, so no row fetches its own. */
export const useJobsQuery = () => useJobs<ListJob>(60_000);
