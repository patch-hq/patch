import type { JSX } from 'react';
import { useWebhooksView, type JobsPageKind } from '../../stores/webhooksViewStore.js';
import { Segmented } from './Segmented.js';

const LABEL = { jobs: 'Jobs', webhooks: 'Webhooks' } as const;
const PAGE = { Jobs: 'jobs', Webhooks: 'webhooks' } as const satisfies Record<string, JobsPageKind>;

/** Jobs | Webhooks, at the head of the Jobs tab. */
export function JobsSeg(): JSX.Element {
  const page = useWebhooksView((s) => s.page);
  const setPage = useWebhooksView((s) => s.setPage);
  return (
    <Segmented
      label="Jobs page"
      testId="jobs-page-seg"
      options={['Jobs', 'Webhooks'] as const}
      value={LABEL[page]}
      onChange={(next) => setPage(PAGE[next])}
    />
  );
}
