// Chat access: which chats may read a webhook's secret and log, subscribe, and change webhooks
// (spec/08 § Chat access). One setting for every webhook.

import { type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import type { WebhookAccess } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import { useChatList, useChatRowsOf } from '@patch/client';
import { LoadState } from '../../components/LoadState.js';
import { useQueryView } from '../../lib/useQueryView.js';
import { useUiStore } from '../../stores/uiStore.js';
import { describeApiError } from '../jobs/editor/describeApiError.js';
import { PageHead } from './PageHead.js';
import { Segmented } from './Segmented.js';
import { Select } from '../../components/Select.js';

const MODES = ['Any chat', 'Chats I allow'] as const;

export function AccessTab(): JSX.Element {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  const chats = useChatList();
  const read = useQuery({
    queryKey: ['webhook-access'],
    queryFn: () => api.getWebhookAccess(),
  });
  const { data } = read;
  const { view, retry } = useQueryView(read);
  const listedRows = useChatRowsOf(data?.chatIds ?? []);
  const put = useMutation({
    mutationFn: (next: WebhookAccess) => api.putWebhookAccess(next),
    onSuccess: (next) => qc.setQueryData(['webhook-access'], next),
    onError: (e) => pushError(errorCopy.failed('save'), { detail: describeApiError(e) }),
  });
  if (data === undefined) {
    return (
      <main
        className="jl-page wh-page"
        data-testid={view === 'failed' ? 'wh-access-error' : 'wh-access-loading'}
      >
        <PageHead crumb="Webhooks" title="Chat access" />
        <LoadState
          view={view}
          failed={{ text: `Failed to load chat access: ${read.error?.message ?? ''}` }}
          onRetry={retry}
        />
      </main>
    );
  }
  const access = data;
  const listed = (access?.chatIds ?? []).map((id, i) => ({ id, row: listedRows[i] }));
  const addable = chats
    .filter(
      (c) =>
        !(access?.chatIds ?? []).includes(c.chatId) &&
        c.status !== 'archived' &&
        c.status !== 'deleted',
    )
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  return (
    <main className="jl-page wh-page" data-testid="wh-access">
      <PageHead crumb="Webhooks" title="Chat access" />
      <div className="wh-accsel">
        <span>Chats that can subscribe</span>
        <Segmented
          label="Chat access"
          testId="wh-access-mode"
          options={MODES}
          value={access?.mode === 'any' ? 'Any chat' : 'Chats I allow'}
          onChange={(m) =>
            access && put.mutate({ ...access, mode: m === 'Any chat' ? 'any' : 'list' })
          }
        />
      </div>
      {access?.mode === 'list' ? (
        <section className="wh-card" data-testid="wh-allowed">
          <h2 className="wh-card-h">Allowed</h2>
          {listed.length === 0 ? <p className="wh-none">No chats allowed</p> : null}
          {listed.map(({ id, row }) => (
            <div className="wh-run" key={id} data-testid="wh-allowed-chat">
              <span className="wh-run-name">{row?.name || id}</span>
              <span className="wh-muted wh-run-sub">{row?.folder ?? ''}</span>
              <button
                type="button"
                className="btn"
                data-testid={`wh-remove-${id}`}
                onClick={() =>
                  put.mutate({ ...access, chatIds: access.chatIds.filter((c) => c !== id) })
                }
              >
                Remove
              </button>
            </div>
          ))}
          <div className="wh-add">
            <Select
              aria-label="Allow a chat"
              data-testid="wh-allow-add"
              value=""
              onChange={(e) => {
                if (e.target.value)
                  put.mutate({ ...access, chatIds: [...access.chatIds, e.target.value] });
              }}
            >
              <option value="">Allow a chat…</option>
              {addable.map((c) => (
                <option key={c.chatId} value={c.chatId}>
                  {c.name || c.chatId}
                </option>
              ))}
            </Select>
          </div>
        </section>
      ) : null}
    </main>
  );
}
