// A chat's own webhook subscriptions (spec/08 § Subscriptions): the jobs it owns that listen on a
// webhook or a group. The chat shows each on its Subscribed row, and tells a delivery from any
// other job fire by the line the subscription gave.

import { useQuery } from '@tanstack/react-query';
import type { Job, WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import type { WebhookSubscriptionRef } from '@patch/wire/rows';
import { api } from '../api/rest.js';
import { targetWords } from '../routes/webhooks/model.js';

export interface ChatSubscription {
  job: Job;
  /** The webhook's or group's own name. */
  target: string;
  /** What the Subscribed row names it: "Personal messages webhooks". */
  targetWords: string;
  /** The one line the chat gave for what it waits for. */
  line: string;
  filter: string | null;
  /** Switched off until the user allows the chat. */
  pending: boolean;
}

export function useChatSubscriptions(chatId: string): ChatSubscription[] {
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.listJobs() as Promise<{ jobs: Job[] }>,
    staleTime: 30_000,
    select: (r) => r.jobs.filter((j) => j.subscription === true && j.ownerChatId === chatId),
  });
  const addresses = useQuery({
    queryKey: ['addresses'],
    queryFn: () => api.listAddresses(),
    staleTime: 30_000,
  });
  const groups = useQuery({
    queryKey: ['webhook-groups'],
    queryFn: () => api.listWebhookGroups(),
    staleTime: 30_000,
  });
  return (jobs.data ?? []).flatMap((job) => {
    const t = job.trigger;
    if (t.type !== 'webhook') return [];
    const kind = t.group !== undefined ? 'group' : 'webhook';
    const target =
      kind === 'group'
        ? groups.data?.groups.find((g: WebhookGroupView) => g.id === t.group)?.name
        : addresses.data?.addresses.find((a: WebhookAddressView) => a.id === t.address)?.name;
    // A target still loading, or deleted along with its subscriptions, is not named wrongly.
    if (target === undefined) return [];
    return [
      {
        job,
        target,
        targetWords: targetWords(target, kind),
        line: job.name,
        filter: typeof job.filter === 'string' ? job.filter : null,
        pending: job.enabled === false,
      },
    ];
  });
}

export function subscriptionRefs(subs: readonly ChatSubscription[]): WebhookSubscriptionRef[] {
  return subs.map((s) => ({ name: s.line, sender: s.target }));
}
