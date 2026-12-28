// The jobs as this device holds them. Everything that lists or looks up a job reads the one copy, so
// a screen opened without a link still has the last list, and a refresh that fails changes nothing.
// A job the person created or edited that has not reached the server yet shows as they left it.
import { useMemo } from 'react';
import {
  jobsCopy,
  outbox,
  submitChange,
  toBody,
  useOutboxVersion,
  type JobDraft,
} from '@patch/client';
import { phaseOf } from '@patch/outbox';
import { jobIdFromUuid } from '@patch/wire/jobs';
import { api } from '../api/rest.js';
import { useRefreshOnDrain } from './useRefreshOnDrain.js';
import { useRefreshWhenUp } from './useRefreshWhenUp.js';

export interface JobsRead<T> {
  /** The jobs the device holds; undefined until the server has answered once. */
  data: { jobs: T[] } | undefined;
  /** Why the latest refresh was refused, only while there is nothing to show. */
  error: Error | null;
  isLoading: boolean;
  refetch(): Promise<void>;
}

type JobRow = { id: string };

function withChanges<T extends JobRow>(jobs: T[]): T[] {
  let out = [...jobs];
  const at = new Map(out.map((j, i) => [j.id, i]));
  const without = (ids: string[]): void => {
    out = out.filter((j) => !ids.includes(j.id));
    at.clear();
    out.forEach((j, i) => at.set(j.id, i));
  };
  const patch = (id: string, body: object): void => {
    const i = at.get(id);
    if (i !== undefined) out[i] = { ...out[i]!, ...body };
  };
  for (const e of outbox.list()) {
    if (e.kind !== 'change') continue;
    // A refused edit is not applied: the row shows the server's copy, with the refusal beside it.
    // A refused create stays, since there is no server copy to fall back to.
    if (e.name !== 'job.create' && phaseOf(e) === 'notSent') continue;
    if (e.name === 'job.patch') {
      const { id, body } = e.body as { id: string; body: object };
      patch(id, body);
    } else if (e.name === 'job.create') {
      const { id, body } = e.body as { id: string; body: object };
      at.set(id, out.length);
      // A create body leaves out what is unset; a job row always says it.
      out.push({ id, filter: null, ...body } as unknown as T);
    } else if (e.name === 'job.delete') {
      without([(e.body as { id: string }).id]);
    } else if (e.name === 'job.sequence') {
      const b = e.body as { patches: { id: string; body: object }[]; deletes: string[] };
      for (const p of b.patches) patch(p.id, p.body);
      without(b.deletes);
    }
  }
  return out;
}

/** Store a draft as a change: an edited address goes first, live, so the job saves against its new settings. Resolves with the job's id. */
export async function saveJobChange(draft: JobDraft): Promise<string> {
  const out = toBody(draft);
  if (out.address) await api.patchAddress(out.address.id, out.address.body);
  if (out.kind === 'patch') {
    await submitChange('job.patch', { id: out.id, body: out.body });
    return out.id;
  }
  const id = jobIdFromUuid(crypto.randomUUID());
  await submitChange('job.create', { id, body: out.body });
  return id;
}

export function useJobs<T extends JobRow = { id: string; name: string }>(
  everyMs?: number,
  enabled = true,
): JobsRead<T> {
  const copy = jobsCopy();
  useRefreshWhenUp(copy, everyMs, enabled);
  const value = copy.use((c) => c.value) as { jobs: T[] } | undefined;
  const refused = copy.use((c) => c.error);
  const version = useOutboxVersion();
  const waiting = useMemo(
    () => outbox.list().filter((e) => e.kind === 'change' && e.name.startsWith('job.')).length,
    [version],
  );
  useRefreshOnDrain(waiting, copy.refresh);
  const data = useMemo(
    () => value && { ...value, jobs: withChanges(value.jobs) },
    [value, version],
  );
  return {
    data,
    error: value === undefined && refused !== null ? new Error(refused) : null,
    isLoading: value === undefined && refused === null,
    refetch: copy.refresh,
  };
}
