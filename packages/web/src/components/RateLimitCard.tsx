// The usage-limit card (spec/12 § A usage or rate limit): the turn that is not
// running yet, why, and what happens next. Full width of the chat. The same card
// as the phone's, drawn from `limitCardView`; a chat carries on by itself, so
// the only buttons are ones that can do something now.

import { CardActions } from './CardActions.js';
import { useEffect, useState, type JSX } from 'react';
import {
  accountChoice,
  accountRows,
  harnessForModel,
  errorCopy,
  limitCardView,
  type OwedLimit,
} from '@patch/wire';
import { CONFIRM_TIMEOUT_MS } from '@patch/wire/pending-confirm';
import {
  type ChatRow,
  usePendingSetting,
  usePresenceStore,
  usePreferencesStore,
  draftLinkedChat,
  linkedChatError,
  useHostModels,
  changeNow,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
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
  const catalogue = useHostModels(row.hostId === '' ? null : row.hostId);

  const [now, setNow] = useState(() => Date.now());
  const providerId = harnessForModel(row.model);
  const rows = accountRows(hosts, shared);
  const pinned = row.preferredAccountId ?? null;
  const view = limitCardView({
    limit: block,
    choice: accountChoice({
      pinnedId: pinned,
      ranOnId: row.account?.id,
      model: row.model,
      hostId: row.hostId,
      secrets: shared?.secrets,
      rows,
      now,
      formatAt: (at) => formatReset(at, now),
    }),
    now,
    formatAt: (at) => formatReset(at, now),
    currentProviderId: providerId,
    rows,
  });
  // The card goes when the host stops owing the turn; until it says so the buttons wait.
  const choosing = usePendingSetting<string | null>({
    chatId: row.chatId,
    name: 'chat.account',
    valueOf: (b: { preferredAccountId: string | null }) => b.preferredAccountId,
    settled: (value) => pinned === value,
    timeoutMs: CONFIRM_TIMEOUT_MS,
    onFail: () => pushError(errorCopy.title('accountNotSwitched')),
  });
  const resetsAt = block.resetsAt ?? block.resumeAt ?? null;
  useEffect(() => {
    if (resetsAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, [resetsAt]);

  const choose = (accountId: string | null): void => {
    changeNow('chat.account', { chatId: row.chatId, preferredAccountId: accountId });
  };
  // spec/04 § Provider switches — another provider is a new chat linked to this one, its first message
  // carrying the request that met the limit, for the user to read, edit and send.
  const moveToProvider = (target: string): void => {
    const model = catalogue.models.find((m) => harnessForModel(m.id) === target);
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
                key={m.id ?? 'auto'}
                type="button"
                className={`btn btn-lg${i === 0 ? ' btn-primary' : ''}`}
                data-testid={`rate-limit-account-${m.id ?? 'auto'}`}
                disabled={choosing.pending}
                onClick={() => choose(m.id)}
              >
                Use {m.label}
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
