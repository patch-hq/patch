import { type Hook, type HookCreateBody, type HookPatchBody } from '@patch/wire/hooks';
import { type WebhookLast } from '@patch/wire/jobs';
import { request } from '../request.js';

export const jobsApi = {
  listJobs: () => request<{ jobs: unknown[] }>('/api/jobs'),
  getJob: (id: string) => request<unknown>(`/api/jobs/${encodeURIComponent(id)}`),
  // The enabled scheduled jobs that re-prompt a chat, with their next fire.
  chatJobTicks: (chatId: string) =>
    request<{ jobs: import('@patch/wire/jobs').ChatJobTick[] }>(
      `/api/chats/${encodeURIComponent(chatId)}/jobs`,
    ),
  createJob: (body: unknown, signal?: AbortSignal) =>
    request<unknown>('/api/jobs', { method: 'POST', repeatable: true, body, signal }),
  patchJob: (id: string, body: unknown, signal?: AbortSignal) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'PATCH', body, signal }),
  /** The addresses webhook jobs listen on, each with how many jobs use it. */
  listAddresses: () =>
    request<{ addresses: import('@patch/wire/jobs').WebhookAddressView[] }>('/api/addresses'),
  patchAddress: (id: string, body: unknown) =>
    request<import('@patch/wire/jobs').WebhookAddressView>(
      `/api/addresses/${encodeURIComponent(id)}`,
      { method: 'PATCH', body },
    ),
  deleteJob: (id: string, signal?: AbortSignal) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE', signal }),
  // Webhooks as their own list (spec/08 § Addresses … § Chat access).
  createAddress: (body: import('@patch/wire/jobs').WebhookAddressCreate) =>
    request<{ address: import('@patch/wire/jobs').WebhookAddressView; secret?: string }>(
      '/api/addresses',
      { method: 'POST', body },
    ),
  deleteAddress: (id: string) =>
    request<unknown>(`/api/addresses/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  rotateSecret: (id: string, keepOldFor: import('@patch/wire/jobs').KeepOldFor) =>
    request<{ address: import('@patch/wire/jobs').WebhookAddressView; secret: string }>(
      `/api/addresses/${encodeURIComponent(id)}/rotate-secret`,
      { method: 'POST', body: { keepOldFor } },
    ),
  endPreviousSecret: (id: string) =>
    request<unknown>(`/api/addresses/${encodeURIComponent(id)}/end-previous-secret`, {
      method: 'POST',
    }),
  listWebhookGroups: () =>
    request<{ groups: import('@patch/wire/jobs').WebhookGroupView[] }>('/api/webhook-groups'),
  createWebhookGroup: (name: string, addresses: string[] = []) =>
    request<unknown>('/api/webhook-groups', { method: 'POST', body: { name, addresses } }),
  renameWebhookGroup: (id: string, name: string) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { name },
    }),
  deleteWebhookGroup: (id: string) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addToWebhookGroup: (id: string, addresses: string[]) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}/addresses`, {
      method: 'POST',
      body: { addresses },
    }),
  removeFromWebhookGroup: (id: string, addresses: string[]) =>
    request<unknown>(`/api/webhook-groups/${encodeURIComponent(id)}/addresses/remove`, {
      method: 'POST',
      body: { addresses },
    }),
  /** The log of one webhook (`address`) or of every webhook in a group (`group`), newest first. */
  webhookRequests: (
    of: { address: string } | { group: string },
    q: { filter?: string; since?: number; limit?: number; cursor?: string } = {},
  ) => {
    const base =
      'address' in of
        ? `/api/addresses/${encodeURIComponent(of.address)}/requests`
        : `/api/webhook-groups/${encodeURIComponent(of.group)}/requests`;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined) params.set(k, String(v));
    const qs = params.toString();
    return request<import('@patch/wire/jobs').WebhookRequestPage>(qs ? `${base}?${qs}` : base);
  },
  webhookRequest: (id: string) =>
    request<import('@patch/wire/jobs').WebhookRequest>(
      `/api/webhook-requests/${encodeURIComponent(id)}`,
    ),
  getWebhookAccess: () => request<import('@patch/wire/jobs').WebhookAccess>('/api/webhook-access'),
  putWebhookAccess: (body: import('@patch/wire/jobs').WebhookAccess) =>
    request<import('@patch/wire/jobs').WebhookAccess>('/api/webhook-access', {
      method: 'PUT',
      body,
    }),
  /** Every chat's webhook subscriptions and watches. */
  listWebhookSubscriptions: () =>
    request<{ subscriptions: import('@patch/wire/jobs').WebhookSubscriptionRow[] }>(
      '/api/webhook-subscriptions',
    ),
  /** A person's grant or revocation of full access to what outside content starts. */
  setOutsideAccess: (id: string, full: boolean) =>
    request<{ full: boolean }>(`/api/jobs/${encodeURIComponent(id)}/outside-access`, {
      method: 'PUT',
      body: { full },
    }),
  unsubscribeWebhook: (id: string) =>
    request<{ state: 'gone' }>(`/api/webhook-subscriptions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  webhookSubscription: (jobId: string) =>
    request<{ state: 'pending' | 'allowed' | 'gone'; chatId?: string }>(
      `/api/webhook-subscriptions/${encodeURIComponent(jobId)}`,
    ),
  answerWebhookSubscription: (jobId: string, answer: 'allow' | 'deny') =>
    request<{ state: 'allowed' | 'gone' }>(
      `/api/webhook-subscriptions/${encodeURIComponent(jobId)}/${answer}`,
      { method: 'POST' },
    ),
  /** Settings → Providers: the `limit` chats that used the most tokens this calendar month. */
  listHooks: () => request<{ hooks: Hook[] }>('/api/hooks'),
  getHook: (id: string) => request<Hook>(`/api/hooks/${encodeURIComponent(id)}`),
  createHook: (body: HookCreateBody) => request<Hook>('/api/hooks', { method: 'POST', body }),
  patchHook: (id: string, body: HookPatchBody) =>
    request<Hook>(`/api/hooks/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteHook: (id: string) =>
    request<void>(`/api/hooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  enableHook: (id: string) =>
    request<Hook>(`/api/hooks/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
      repeatable: true,
    }),
  disableHook: (id: string) =>
    request<Hook>(`/api/hooks/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
      repeatable: true,
    }),
  /**
   * Run a check once on its host, for a job that may not be saved yet. Nothing
   * is recorded and nothing starts. Not repeatable: it runs a command.
   */
  testGate: (body: import('@patch/wire/jobs').JobGateTestBody, signal?: AbortSignal) =>
    request<import('@patch/wire/jobs').JobGateTestResult>('/api/jobs/gate-test', {
      method: 'POST',
      body,
      signal,
      // The command may run for its whole time limit before the host answers.
      timeoutMs: (body.gate.timeoutMs ?? 60_000) + 15_000,
    }),
  jobWebhooks: (id: string) =>
    request<{ webhooks: unknown[]; last?: WebhookLast }>(
      `/api/jobs/${encodeURIComponent(id)}/webhooks?limit=1`,
    ),
  jobRuns: (id: string, limit = 5) =>
    request<{
      runs: Array<{
        ts: number;
        jobId: string;
        status:
          | 'ok'
          | 'filter-rejected'
          | 'filter-error'
          | 'dispatch-error'
          | 'buffered'
          | 'queued'
          | 'slot-timeout'
          | 'chat-error'
          // The two ways a job's gate stops a fire (spec/08 § Gate). Separate
          // statuses because only one of them is news: held is the gate working,
          // error is the gate broken.
          | 'gate-held'
          | 'gate-error';
        trigger?: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        error?: string;
        action?: {
          type: 'spawn' | 'message' | 'continue' | 'script';
          chatId?: string;
          folder?: string;
          // `script` fires only: a command has no chat to open and read, so its
          // exit code and output tail ARE the record of what it did (@patch/wire
          // `ScriptAction`). Absent on every other action type — which is not
          // the same as `exitCode: null`, the code a KILLED command reports.
          exitCode?: number | null;
          output?: string;
        };
      }>;
    }>(`/api/jobs/${encodeURIComponent(id)}/runs?limit=${limit}`),
  // The concurrency gate's queue for one job (spec/08 § Concurrency): what it
  // is running now and what is waiting behind its limit.
  jobQueue: (id: string) =>
    request<{
      /** null when the job has no limit, in which case nothing can queue. */
      concurrency: number | null;
      inFlight: Array<{
        chatId: string;
        localId: string;
        startedAt: number;
        trigger: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        actionType: 'spawn' | 'message' | 'continue';
        hostId: string | null;
        folder?: string;
      }>;
      queued: Array<{
        fireId: string;
        queuedAt: number;
        chatId: string;
        trigger: 'cron' | 'recurrence' | 'follows' | 'webhook' | 'manual';
        actionType: 'spawn' | 'message' | 'continue';
        hostId: string | null;
        folder?: string;
      }>;
    }>(`/api/jobs/${encodeURIComponent(id)}/queue`),
  enableJob: (id: string) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
      repeatable: true,
    }),
  disableJob: (id: string) =>
    request<unknown>(`/api/jobs/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
      repeatable: true,
    }),
  // POST /api/jobs/:id/run (spec/08 ## Manual run) — fires the job's action
  // once, immediately, outside its normal trigger.
  // `draft` fires that unsaved patch body instead of the saved job.
  runJob: (id: string, draft?: unknown) =>
    request<{ status: 'sent' | 'buffered' | 'queued'; fireId: string }>(
      `/api/jobs/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
        ...(draft !== undefined ? { body: { draft } } : {}),
      },
    ),
  // POST /api/jobs/recurrence/translate (spec/08 § Recurrence) — the job
  // editor's natural-language schedule input. Round-trips to the named
  // host's one-shot Claude call; the server has already re-validated the
  // rrule and re-described it before this ever resolves, so `description`
  // is safe to show as the confirmation preview verbatim.
  translateRecurrenceRule: (hostId: string, phrase: string) =>
    request<{ rrule: string; description: string }>('/api/jobs/recurrence/translate', {
      method: 'POST',
      repeatable: true,
      body: { hostId, phrase },
    }),
};
