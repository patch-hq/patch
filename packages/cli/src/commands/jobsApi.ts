// The jobs `patch jobs` and `patch hooks` read, from whichever service this transport reaches:
// the host's control routes over its socket, the server's /api/jobs over REST.

import { jobsList, jobWebhooks, type RouteResult } from '@patch/wire/control';
import type { Transport } from '../transport/index.js';

type Listed = RouteResult<typeof jobsList>;

export function listJobs(t: Transport): Promise<Listed> {
  return t.kind === 'uds' ? t.call(jobsList, { query: {} }) : t.get<Listed>('/api/jobs');
}

/** One job by id. The host socket has no route for one, so there it is looked for in the caller's own, then in every job. */
export async function findJob(t: Transport, id: string): Promise<Listed['jobs'][number]> {
  if (t.kind !== 'uds') return t.get(`/api/jobs/${id}`);
  const among = ({ jobs }: Listed) => jobs.find((j) => j.id === id);
  const job =
    among(await t.call(jobsList, { query: { unasked: 'true' } })) ?? among(await listJobs(t));
  if (!job) throw new Error(`job not found: ${id}`);
  return job;
}

export function jobWebhookRows(
  t: Transport,
  id: string,
  limit: number,
): Promise<{ webhooks: unknown[] }> {
  return t.kind === 'uds'
    ? t.call(jobWebhooks, { params: { id }, query: { limit } })
    : t.get<{ webhooks: unknown[] }>(`/api/jobs/${id}/webhooks?limit=${limit}`);
}
