import type { JSX } from 'react';
import { outsideAccessLabel } from '@patch/client';
import { api } from '../../api/rest.js';
import { Field } from '../jobs/editor/Field.js';
import { useJobsQuery } from '../jobs/list/useJobsQuery.js';
import { useWebhookWrite } from './hooks.js';
import { Select } from '../../components/Select.js';

/** The saved job's standing on outside content. It is changed at once, apart from the job's draft. */
export function OutsideAccessField({ jobId }: { jobId: string }): JSX.Element | null {
  const { data } = useJobsQuery();
  const set = useWebhookWrite('save', (full: boolean) => api.setOutsideAccess(jobId, full));
  const job = data?.jobs.find((j) => j.id === jobId);
  if (!job || job.action.type === 'script') return null;
  return (
    <Field label="Outside content">
      <Select
        value={job.outsideAccess === undefined ? 'restricted' : 'full'}
        data-testid="job-outside-access"
        disabled={set.isPending}
        onChange={(e) => set.mutate(e.target.value === 'full')}
      >
        <option value="restricted">{outsideAccessLabel(undefined)}</option>
        <option value="full">{outsideAccessLabel(job.outsideAccess ?? 'granted')}</option>
      </Select>
    </Field>
  );
}
