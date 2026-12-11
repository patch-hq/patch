import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { JobListEntry } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';
import { JobFacts } from './JobFacts.js';
import { RunsCard } from './RunsCard.js';
import { RunsHeader } from './RunsHeader.js';
import './runs.css';

export function RunsTab({ jobId, run }: { jobId: string; run?: string | undefined }): JSX.Element {
  const { data, error } = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: JobListEntry[] }>,
  });
  const job = data?.jobs.find((j) => j.id === jobId);
  return (
    <main className="runs-tab" data-testid="job-runs-tab" data-job={jobId}>
      {error ? (
        <p className="error">Couldn't load the job: {(error as Error).message}</p>
      ) : !data ? null : !job ? (
        <p className="error">Job not found</p>
      ) : (
        <>
          <RunsHeader job={job} />
          <JobFacts job={job} />
          <RunsCard jobId={jobId} marked={run} />
        </>
      )}
    </main>
  );
}
