// The usage-limit card (spec/12 § A usage or rate limit): the turn that is not
// running yet, why, and what happens next. Full width of the chat. The same card
// as the phone's, drawn from `limitCardView`; a chat carries on by itself, so
// the only buttons are ones that can do something now.

import { CardActions } from './CardActions.js';
import { useEffect, useState, type JSX } from 'react';
import {
  accountRows,
  harnessForModel,
  errorCopy,
  limitCardView,
  type OwedLimit,
} from '@patch/wire';
import {
  type ChatRow,
  usePresenceStore,
  usePreferencesStore,
  draftLinkedChat,
  linkedChatError,
  getModelCatalog,
  loadModels,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { getActiveWs } from '../api/ws.js';
import { EXTRA_USAGE_URL, formatReset, formatResetDetail } from '../lib/usage.js';
import { openPath } from '../lib/open.js';

const EXTRA_USAGE_URLS: Record<string, string> = {
  claude: EXTRA_USAGE_URL,
  codex: 'https://chatgpt.com/codex/settings/usage',
};

export function RateLimitCard({ row }: { row: ChatRow }): JSX.Element | null {
  // The body holds hooks that fetch; a chat with no limit must not run them.
  const limit = row.chatStatus?.limit;
  if (!limit) return null;
  return <RateLimitCardBody row={row} block={limit} />;
}

function RateLimitCardBody({ row, block }: { row: ChatRow; block: OwedLimit }): JSX.Element {
  const shared = usePreferencesStore((s) => s.shared);
  const hosts = usePresenceStore((s) => s.hosts);
  const pushError = useUiStore((s) => s.pushError);

  const [now, setNow] = useState(() => Date.now());
  const providerId = harnessForModel(row.model);
  const view = limitCardView({
    limit: block,
    now,
    formatAt: (at) => formatReset(at, now),
    pinnedAccountId: row.preferredAccountId ?? null,
    currentProviderId: providerId,
    rows: accountRows(hosts, shared),
  });
  const resetsAt = block.resetsAt ?? block.resumeAt ?? null;
  useEffect(() => {
    if (resetsAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, [resetsAt]);

  // The person is choosing another account for this chat: the host carries on at once if it has credit.
  const moveTo = (accountId: string): void => {
    getActiveWs()?.send({
      type: 'chat.account_request',
      chatId: row.chatId,
      preferredAccountId: accountId,
    });
  };
  // spec/04 § Provider switches — another provider is a new chat linked to this one, its first message
  // carrying the request that met the limit, for the user to read, edit and send.
  const moveToProvider = (target: string): void => {
    if (row.hostId !== '') void loadModels(row.hostId);
    const model = getModelCatalog().models.find((m) => harnessForModel(m.id) === target);
    if (!model) {
      pushError(errorCopy.title('noModelAvailable'), { detail: target });
      return;
    }
    draftLinkedChat(row.chatId, model.id).then(openPath, (err: unknown) =>
      pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
    );
  };

  const hasActions = view.moves.length > 0 || view.providers.length > 0 || view.extraUsage;
  return (
    <div className="msg msg-system rate-limit-bubble" data-testid="rate-limit-bar">
      <div className="content">
        <div className="limit-head">
          <p className="rate-limit-headline" data-testid="rate-limit-headline">
            {view.heading}
          </p>
          {resetsAt === null || view.countdown === null ? null : (
            <span
              className="limit-when"
              data-testid="rate-limit-countdown"
              title={formatResetDetail(resetsAt)}
            >
              {view.countdown}
            </span>
          )}
        </div>
        <p className="limit-unsent" data-testid="rate-limit-next">
          {view.next}
        </p>
        {hasActions ? (
          <CardActions>
            {view.moves.map((m, i) => (
              <button
                key={m.id}
                type="button"
                className={`btn btn-lg${i === 0 ? ' btn-primary' : ''}`}
                data-testid={`rate-limit-account-${m.id}`}
                onClick={() => moveTo(m.id)}
              >
                {m.text}
              </button>
            ))}
            {view.providers.map((p, i) => (
              <button
                key={p.id}
                type="button"
                className={`btn btn-lg${view.moves.length === 0 && i === 0 ? ' btn-primary' : ''}`}
                data-testid={`rate-limit-provider-${p.id}`}
                onClick={() => moveToProvider(p.id)}
              >
                Switch to {p.label}
              </button>
            ))}
            {view.extraUsage ? (
              <a
                className={`btn btn-lg${view.moves.length + view.providers.length === 0 ? ' btn-primary' : ''}`}
                data-testid="rate-limit-extra-usage"
                href={EXTRA_USAGE_URLS[providerId] ?? EXTRA_USAGE_URL}
                target="_blank"
                rel="noreferrer"
              >
                Extra usage ↗
              </a>
            ) : null}
          </CardActions>
        ) : null}
      </div>
    </div>
  );
}
