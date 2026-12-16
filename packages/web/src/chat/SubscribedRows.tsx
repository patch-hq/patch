// What a chat is waiting for from webhooks (spec/08 § Subscriptions), one row each under the chat
// header: the webhook or group it listens on and the line the chat gave for it. The funnel shows
// the filter that decides which requests wake it. A subscription has no end date.

import { useState, type JSX } from 'react';
import { Funnel, X } from 'lucide-react';
import { api } from '../api/rest.js';
import { useWebhookWrite } from '../routes/webhooks/hooks.js';
import { useChatSubscriptions, type ChatSubscription } from './useChatSubscriptions.js';

function Row({ sub }: { sub: ChatSubscription }): JSX.Element {
  const [open, setOpen] = useState(false);
  const unsubscribe = useWebhookWrite('remove', () => api.unsubscribeWebhook(sub.id));
  return (
    <>
      <div className="sub-row" data-testid="subscribed-row">
        <span className="sub-lab">Subscribed</span>
        <span className="sub-txt">
          <span className="sub-src" data-testid="subscribed-target">
            {sub.targetWords}
          </span>
          <span data-testid="subscribed-line">{sub.line}</span>
          {sub.pending ? <span className="sub-pending">Not allowed yet</span> : null}
        </span>
        <button
          type="button"
          className={`sub-ic${open ? ' on' : ''}`}
          title="Filter"
          aria-label="Filter"
          aria-expanded={open}
          data-testid="subscribed-filter"
          onClick={() => setOpen((o) => !o)}
        >
          <Funnel size={15} aria-hidden />
        </button>
        <button
          type="button"
          className="sub-ic"
          title="Unsubscribe"
          aria-label="Unsubscribe"
          data-testid="subscribed-end"
          disabled={unsubscribe.isPending}
          onClick={() => unsubscribe.mutate()}
        >
          <X size={15} aria-hidden />
        </button>
      </div>
      {open ? (
        <div className="sub-open">
          <pre className="sub-json" data-testid="subscribed-filter-text">
            {sub.filter ?? 'No filter'}
          </pre>
        </div>
      ) : null}
    </>
  );
}

export function SubscribedRows({ chatId }: { chatId: string }): JSX.Element | null {
  const subs = useChatSubscriptions(chatId);
  if (subs.length === 0) return null;
  return (
    <div className="sub-rows" data-testid="subscribed">
      {subs.map((s) => (
        <Row key={s.id} sub={s} />
      ))}
    </div>
  );
}
