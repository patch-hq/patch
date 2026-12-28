import React from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { webhookPreset, type WebhookAddressView } from '@patch/wire/jobs';
import {
  deviceCopy,
  isApplied,
  jobsCopy,
  outbox,
  useLoad,
  useOutboxVersion,
  type LoadView,
} from '@patch/client';
import { api } from '../api/rest';
import type { ChangeEntry, QueueEntry } from '@patch/outbox';

type JobRow = Record<string, unknown>;

/** How often the jobs on screen are asked for again. */
export const JOBS_REFRESH_MS = 15_000;

/** The jobs as the person left them: each waiting `job.patch` laid over its job, each waiting `job.create` added, each waiting `job.delete` gone. */
export function withChanges(rows: readonly JobRow[], entries: readonly ChangeEntry[]): JobRow[] {
  if (entries.length === 0) return rows as JobRow[];
  const bodies = new Map<string, JobRow>();
  const deleted = new Set<string>();
  for (const e of [...entries].sort((a, b) => a.at - b.at)) {
    if (e.name === 'job.delete') {
      deleted.add((e.body as { id: string }).id);
      continue;
    }
    const { id, body } = e.body as { id: string; body: JobRow };
    bodies.set(id, { ...bodies.get(id), ...body });
  }
  const placed = new Set<string>();
  const out = rows
    .filter((r) => !deleted.has(String(r['id'])))
    .map((r) => {
      const id = String(r['id']);
      const body = bodies.get(id);
      if (!body) return r;
      placed.add(id);
      return { ...r, ...body };
    });
  for (const [id, body] of bodies)
    if (!placed.has(id) && !deleted.has(id)) out.push({ id, ...body });
  return out;
}

const isJobChange = (e: QueueEntry): e is ChangeEntry =>
  e.kind === 'change' && e.name.startsWith('job.') && isApplied(e);

/**
 * The server sends nothing when a job is added or changed from another device, so a screen that lists
 * jobs asks again on a timer while it is in front, and whenever the app comes back.
 */
export function useJobsRefreshing(): void {
  useFocusEffect(
    React.useCallback(() => {
      const timer = setInterval(() => void jobsCopy().refresh(), JOBS_REFRESH_MS);
      const app = AppState.addEventListener('change', (s) => {
        if (s === 'active') void jobsCopy().refresh();
      });
      return () => {
        clearInterval(timer);
        app.remove();
      };
    }, []),
  );
}

/** The jobs held on the device, refreshed whenever the screen is focused. A failed refresh leaves them as they were. */
export const refreshJobs = (): Promise<unknown> => Promise.resolve(jobsCopy().refresh());

export function useJobs(): {
  jobs: JobRow[] | undefined;
  error: string | null;
  view: LoadView;
  retry(): Promise<void>;
} {
  const copy = useLoad(jobsCopy());
  const version = useOutboxVersion();
  useFocusEffect(
    React.useCallback(() => {
      void jobsCopy().refresh();
    }, []),
  );
  const jobs = React.useMemo(
    () =>
      copy.value === undefined
        ? undefined
        : withChanges(copy.value.jobs as JobRow[], outbox.list().filter(isJobChange)),
    [copy.value, version],
  );
  return { jobs, error: copy.error, view: copy.view, retry: copy.retry };
}

const addressesCopy = () => deviceCopy('addresses', () => api.listAddresses());

/** The webhook addresses held on the device, asked again when the screen opens. */
export function useAddresses(): WebhookAddressView[] | undefined {
  const copy = addressesCopy().use();
  React.useEffect(() => void addressesCopy().refresh(), []);
  return copy.value?.addresses;
}

/** The label each webhook address sender shows under its jobs. */
export function useSenders(): Record<string, string> {
  const addresses = useAddresses();
  return React.useMemo(
    () =>
      Object.fromEntries(
        (addresses ?? []).flatMap((x) => {
          const label = webhookPreset(x.preset)?.label;
          return label ? [[x.id, label] as const] : [];
        }),
      ),
    [addresses],
  );
}
