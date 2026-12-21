// What the job editor offers choices from: the account's jobs (groups, follow
// targets), its webhook addresses, and the skills and models of the host the
// action runs on. A failed load says so; it never leaves a plausible-looking list.

import React from 'react';
import { Alert } from 'react-native';
import type { Job, WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../api/rest';

/** Load once on mount, alert on failure. */
function useLoaded<T>(load: () => Promise<T>, failed: string, empty: T): T {
  const [value, setValue] = React.useState(empty);
  React.useEffect(() => {
    let live = true;
    load()
      .then((v) => live && setValue(v))
      .catch((e: Error) => live && Alert.alert(failed, e.message));
    return () => {
      live = false;
    };
  }, []);
  return value;
}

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
  const jobs = useLoaded(
    async () => (await api.listJobs()).jobs as Job[],
    'Failed to load jobs',
    NO_JOBS,
  );
  const addresses = useLoaded(
    async () => (await api.listAddresses()).addresses,
    'Failed to load addresses',
    NO_ADDRESSES,
  );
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
