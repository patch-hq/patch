// A chat's own webhook subscriptions (spec/08 § Subscriptions): what it listens on and the line it
// gave for it. The chat shows each on its Subscribed row.

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { targetWords } from '../routes/webhooks/model.js';

export interface ChatSubscription {
  id: string;
  /** The webhook's or group's own name. */
  target: string;
  /** What the Subscribed row names it: "Personal messages webhooks". */
  targetWords: string;
  /** The one line the chat gave for what it waits for. */
  line: string;
  filter: string | null;
  /** Waiting for the user to allow the chat. */
  pending: boolean;
}

export function useChatSubscriptions(chatId: string): ChatSubscription[] {
  const { data } = useQuery({
    queryKey: ['webhook-subscriptions'],
    queryFn: () => api.listWebhookSubscriptions(),
    staleTime: 30_000,
  });
  return (data?.subscriptions ?? []).flatMap((s) => {
    const kind = s.group !== undefined ? 'group' : 'webhook';
    const target = (s.group ?? s.webhook)?.name;
    // A target deleted along with its subscriptions is not named wrongly.
    if (s.chatId !== chatId || target === undefined) return [];
    return [
      {
        id: s.id,
        target,
        targetWords: targetWords(target, kind),
        line: s.description,
        filter: s.filter,
        pending: s.pending,
      },
    ];
  });
}
