// A chat's own webhook subscriptions (spec/08 § Subscriptions): the jobs it owns that listen on a
// webhook or a group. The Subscribed rows under the chat header and the Allow card above the
// composer read the same list, so answering the card moves the row without a second request.

import { create } from 'zustand';
import type { Job, WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../api/rest';
import { targetWords } from '../lib/webhooks';

export interface ChatSubscription {
  jobId: string;
  /** The webhook's or group's own name. */
  target: string;
  targetKind: 'webhook' | 'group';
  /** What the Subscribed row names it: "Personal messages webhooks". */
  targetWords: string;
  /** The one line the chat gave for what it waits for. */
  line: string;
  filter: string | null;
  /** Switched off until the user allows the chat. */
  pending: boolean;
}

/** The subscriptions of one chat, named by the webhook or group each listens on. */
export function subscriptionsOf(
  chatId: string,
  jobs: readonly Job[],
  addresses: readonly WebhookAddressView[],
  groups: readonly WebhookGroupView[],
): ChatSubscription[] {
  return jobs.flatMap((job) => {
    const t = job.trigger;
    if (job.subscription !== true || job.ownerChatId !== chatId || t.type !== 'webhook') return [];
    const targetKind = t.group !== undefined ? 'group' : 'webhook';
    const target =
      targetKind === 'group'
        ? groups.find((g) => g.id === t.group)?.name
        : addresses.find((a) => a.id === t.address)?.name;
    // A target deleted along with its subscriptions is not named wrongly.
    if (target === undefined) return [];
    return [
      {
        jobId: job.id,
        target,
        targetKind,
        targetWords: targetWords(target, targetKind),
        line: job.name,
        filter: typeof job.filter === 'string' ? job.filter : null,
        pending: job.enabled === false,
      },
    ];
  });
}

interface SubscriptionsState {
  byChat: Record<string, ChatSubscription[]>;
  error: string | null;
  /** Read the chat's subscriptions again. A failure is kept for the screen to say. */
  load(chatId: string): Promise<void>;
}

export const useSubscriptionsStore = create<SubscriptionsState>((set) => ({
  byChat: {},
  error: null,
  load: async (chatId) => {
    try {
      const [jobs, addresses, groups] = await Promise.all([
        api.listJobs(),
        api.listAddresses(),
        api.listWebhookGroups(),
      ]);
      const subs = subscriptionsOf(chatId, jobs.jobs as Job[], addresses.addresses, groups.groups);
      set((s) => ({ byChat: { ...s.byChat, [chatId]: subs }, error: null }));
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
}));

const NONE: ChatSubscription[] = [];
export const selectSubscriptions =
  (chatId: string) =>
  (s: SubscriptionsState): ChatSubscription[] =>
    s.byChat[chatId] ?? NONE;
