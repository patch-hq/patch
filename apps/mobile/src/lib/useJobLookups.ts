// What the job editor offers choices from: the account's jobs (groups, follow
// targets), its webhook addresses, and the skills and models of the host the
// action runs on. The jobs and addresses are the device's copies.

import React from 'react';
import type { Job, WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../api/rest';
import { useAddresses, useJobs } from './useJobs';

/** Re-ask whenever `key` changes; a failed ask empties the list rather than keeping the last host's. */
function useAsked<T>(key: string | null, ask: (key: string) => Promise<T>, empty: T): T {
  const [value, setValue] = React.useState(empty);
  React.useEffect(() => {
    if (key === null) {
      setValue(empty);
      return;
    }
    let live = true;
    ask(key)
      .then((v) => live && setValue(v))
      .catch(() => live && setValue(empty));
    return () => {
      live = false;
    };
  }, [key]);
  return value;
}

const NO_JOBS: Job[] = [];
const NO_ADDRESSES: readonly WebhookAddressView[] = [];
const NO_SKILLS = {
  skills: [] as string[],
  paths: undefined as Record<string, string> | undefined,
};
const NO_MODELS: Array<{ id: string; label: string }> = [];

export function useJobLookups(
  skillScope: { hostId: string; folder: string },
  modelHostId: string | null,
) {
  const jobs = (useJobs().jobs as Job[] | undefined) ?? NO_JOBS;
  const addresses = useAddresses() ?? NO_ADDRESSES;
  const { hostId, folder } = skillScope;
  const skills = useAsked(
    folder === '' || hostId === '' ? null : `${hostId}\n${folder}`,
    async () => {
      const r = await api.skills(folder, hostId);
      return { skills: r.skills ?? [], paths: r.paths };
    },
    NO_SKILLS,
  );
  const models = useAsked(
    modelHostId,
    async (id) => (await api.models(id)).models ?? [],
    NO_MODELS,
  );
  return { jobs, addresses, skills, models };
}
