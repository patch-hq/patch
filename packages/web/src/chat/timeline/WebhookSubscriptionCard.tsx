// The card a chat shows when it asked to subscribe to a webhook and is not allowed yet: one
// sentence, Allow or Deny. Where it stands is read from the server, so a card drawn again after a
// reload shows what was answered (spec/08 § Chat access).

import type { JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import type { SystemLineOf } from '@patch/wire';
import { api } from '../../api/rest.js';
import { describeApiError } from '../../routes/jobs/editor/describeApiError.js';
import { useUiStore } from '../../stores/uiStore.js';

type Line = SystemLineOf<'webhook_subscription'>;

export function WebhookSubscriptionCard({ line }: { line: Line }): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const key = ['webhook-subscription', line.jobId];
  const state = useQuery({ queryKey: key, queryFn: () => api.webhookSubscription(line.jobId) });
  const answer = useMutation({
    mutationFn: (a: 'allow' | 'deny') => api.answerWebhookSubscription(line.jobId, a),
    onSuccess: (r) => {
      qc.setQueryData(key, r);
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      void qc.invalidateQueries({ queryKey: ['webhook-access'] });
    },
    onError: (e) => pushError(errorCopy.failed('permission'), { detail: describeApiError(e) }),
  });
  const where = state.data?.state;
  return (
    <div
      className="sub-ask"
      data-testid="webhook-subscription-card"
      data-state={where ?? 'loading'}
    >
      <div className="sub-ask-b">
        Subscribe to the <b>{line.target}</b> {line.targetKind === 'group' ? 'webhooks' : 'webhook'}{' '}
        for {line.name}?
      </div>
      {where === 'pending' ? (
        <div className="sub-ask-a">
          <button
            type="button"
            className="btn"
            disabled={answer.isPending}
            data-testid="webhook-subscription-deny"
            onClick={() => answer.mutate('deny')}
          >
            Deny
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={answer.isPending}
            data-testid="webhook-subscription-allow"
            onClick={() => answer.mutate('allow')}
          >
            Allow
          </button>
        </div>
      ) : state.isError ? (
        <div className="sub-ask-a wh-error">{describeApiError(state.error)}</div>
      ) : where === 'allowed' ? (
        <div className="sub-ask-a wh-muted" data-testid="webhook-subscription-result">
          Allowed
        </div>
      ) : where === 'gone' ? (
        <div className="sub-ask-a wh-muted" data-testid="webhook-subscription-result">
          Denied
        </div>
      ) : null}
    </div>
  );
}
