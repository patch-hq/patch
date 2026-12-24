// A chat's own webhook subscriptions (spec/08 § Subscriptions): the records it owns that listen on a
// webhook or a group. The Subscribed rows under the chat header and the Allow card above the
// composer read the same list, so answering the card moves the row without a second request.

import { createAccountStore } from '@patch/client';
import type { WebhookSubscriptionRow } from '@patch/wire/jobs';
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
  /** Waiting for the user to allow the chat. */
  pending: boolean;
}

/** The subscriptions of one chat, as the server lists them. */
export function subscriptionsOf(
  chatId: string,
  rows: readonly WebhookSubscriptionRow[],
): ChatSubscription[] {
  return rows.flatMap((s) => {
    const targetKind = s.group !== undefined ? 'group' : 'webhook';
    const target = (s.group ?? s.webhook)?.name;
    // A target deleted along with its subscriptions is not named wrongly.
    if (s.chatId !== chatId || target === undefined) return [];
    return [
      {
        jobId: s.id,
        target,
        targetKind,
        targetWords: targetWords(target, targetKind),
        line: s.description,
        filter: s.filter,
        pending: s.pending,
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

export const useSubscriptionsStore = createAccountStore<SubscriptionsState>((set) => ({
  byChat: {},
  error: null,
  load: async (chatId) => {
    try {
      const { subscriptions } = await api.listWebhookSubscriptions();
      const subs = subscriptionsOf(chatId, subscriptions);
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
