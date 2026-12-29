// JobBar — the banner under the header of a chat a job created, opening that
// job (spec/14 § Main chat panel — Job bar). Names the job: `Run by "x" job`.
//
// `jobId` is set once at spawn (spec/08 § Action) and never changes. Chats no
// job created have no bar.

import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Job } from '@patch/wire/jobs';
import { waitWords } from '@patch/client';
import { useQueryView } from '../lib/useQueryView.js';
import { api } from '../api/rest.js';
import { Banner, BannerDismiss } from './Banner.js';
import { useOpenable } from '../lib/useOpenable.js';
import { formatDateTime } from '../lib/formatDateTime.js';

// Chats whose bar the user dismissed, for the life of the page.
const dismissed = new Set<string>();

export function JobBar({
  chatId,
  jobId,
  at,
}: {
  chatId: string;
  jobId: string;
  at: number;
}): JSX.Element | null {
  const [hidden, setHidden] = useState(dismissed.has(chatId));
  const open = useOpenable({ kind: 'job', jobId }, 'add');
  const read = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api.getJob(jobId) as Promise<Job>,
  });
  const { data, error } = read;
  const { view, retry } = useQueryView(read, ['job', jobId]);
  if (hidden) return null;
  const label = data
    ? `Run by "${data.name}" job · ${formatDateTime(at)}`
    : view === 'failed'
      ? `Could not load this job: ${(error as Error).message}`
      : waitWords(view, 'Loading job…');
  return (
    <Banner
      tone="muted"
      className="banner-chat"
      testId="job-bar"
      actions={
        <>
          {data === undefined && (view === 'failed' || view === 'slow') ? (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="job-bar-retry"
              onClick={retry}
            >
              Retry
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            data-testid="job-bar-link"
            title="Open job"
            onClick={open.onClick}
            onAuxClick={open.onAuxClick}
            onContextMenu={open.onContextMenu}
          >
            Open job
          </button>
          {open.menu}
          <BannerDismiss
            label="Dismiss"
            testId="job-bar-dismiss"
            onClick={() => {
              dismissed.add(chatId);
              setHidden(true);
            }}
          />
        </>
      }
    >
      {label}
    </Banner>
  );
}
