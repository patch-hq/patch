import type { JSX } from 'react';
import { errorCopy } from '@patch/wire';
import { jobsCopy, useLoad } from '@patch/client';
import { LoadState } from '../../../components/LoadState.js';
import { useJobs } from '../../../lib/jobs.js';
import type { JobListEntry } from '@patch/wire/jobs';
import { JobFacts } from './JobFacts.js';
import { RunsCard } from './RunsCard.js';
import { RunsHeader } from './RunsHeader.js';

export function RunsTab({ jobId, run }: { jobId: string; run?: string | undefined }): JSX.Element {
  const { data } = useJobs<JobListEntry>();
  const { view, retry } = useLoad(jobsCopy());
  const job = data?.jobs.find((j) => j.id === jobId);
  return (
    <main className="runs-tab" data-testid="job-runs-tab" data-job={jobId}>
      {!data ? (
        <LoadState
          view={view}
          failed={errorCopy.title('loadListFailed')}
          onRetry={() => void retry()}
        />
      ) : !job ? (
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
