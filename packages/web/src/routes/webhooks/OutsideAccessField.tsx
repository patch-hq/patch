import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { OUTSIDE_ACCESS_WORDS, useOutsideSetByAccount } from '@patch/client';
import { api } from '../../api/rest.js';
import { Field } from '../jobs/editor/Field.js';
import { useJobsQuery } from '../jobs/list/useJobsQuery.js';
import { useWebhookWrite } from './hooks.js';
import { Segmented } from './Segmented.js';

const WORDS = [OUTSIDE_ACCESS_WORDS.ask, OUTSIDE_ACCESS_WORDS.settings] as const;

/** The saved job's standing on outside content. It is changed at once, apart from the job's draft. */
export function OutsideAccessField({ jobId }: { jobId: string }): JSX.Element | null {
  const { data } = useJobsQuery();
  const set = useWebhookWrite('save', (useSettings: boolean) =>
    api.setOutsideAccess(jobId, useSettings),
  );
  const job = data?.jobs.find((j) => j.id === jobId);
  const setByAccount = useOutsideSetByAccount();
  if (!job || job.action.type === 'script') return null;
  return (
    <Field label="Agent access">
      <Segmented
        label="Agent access"
        testId="job-outside-access"
        options={WORDS}
        value={setByAccount || job.outsideAccess !== undefined ? WORDS[1] : WORDS[0]}
        disabled={setByAccount}
        onChange={(next) => {
          if (!set.isPending) set.mutate(next === WORDS[1]);
        }}
      />
      <Link to="/settings/agent-access" data-testid="job-outside-settings">
        Settings
      </Link>
    </Field>
  );
}
