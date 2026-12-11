// The jobs `patch jobs` and `patch hooks` read, from whichever service this transport reaches:
// the host's control routes over its socket, the server's /api/jobs over REST.

import { jobsList, jobWebhooks, type RouteResult } from '@patch/wire/control';
import type { Transport } from '../transport/index.js';

type Listed = RouteResult<typeof jobsList>;

export function listJobs(t: Transport): Promise<Listed> {
  return t.kind === 'uds' ? t.call(jobsList, {}) : t.get<Listed>('/api/jobs');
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
