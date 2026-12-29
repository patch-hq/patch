// What the job editor offers choices from: the account's jobs (groups, follow
// targets), its webhook addresses, and the skills of the host the
// action runs on. The jobs and addresses are the device's copies.

import type { Job, WebhookAddressView } from '@patch/wire/jobs';
import { useAddresses, useJobs } from './useJobs';
import { useSkillFiles } from './useSkillFiles';

const NO_JOBS: Job[] = [];
const NO_ADDRESSES: readonly WebhookAddressView[] = [];

export function useJobLookups(skillScope: { hostId: string; folder: string }) {
  const jobs = (useJobs().jobs as Job[] | undefined) ?? NO_JOBS;
  const addresses = useAddresses() ?? NO_ADDRESSES;
  const skills = useSkillFiles(skillScope.hostId, skillScope.folder, true);
  return { jobs, addresses, skills };
}
