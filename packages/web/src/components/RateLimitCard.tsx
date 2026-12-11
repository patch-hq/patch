// The usage-limit card (spec/12 § A usage or rate limit): the turn that is not
// running yet, why, and what can be done about it. Full width of the chat.
//
// The same four controls are always drawn. One that cannot help is disabled
// with a tooltip saying why, never hidden (`lib/limitControls.ts`). A model
// change is not offered: a session or weekly limit covers every model on the
// account, so it cannot escape one.

import { useEffect, useState, type JSX } from 'react';
import {
  accountRows,
  harnessForModel,
  LIMIT_BEHAVIOUR_LABELS,
  LimitBehaviour,
  errorCopy,
  limitCardView,
  limitControls,
  limitNextText,
  type LimitControl,
  type OwedLimit,
} from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { getActiveWs } from '../api/ws.js';
import { patchShared } from '../routes/settings/sharedWrite.js';
import { getModelCatalog, loadModels } from '../lib/models.js';
import { EXTRA_USAGE_URL, formatReset, formatResetDetail } from '../lib/usage.js';
import { LimitMenu } from './LimitMenu.js';
import { Link } from 'react-router-dom';
import { draftLinkedChat, linkedChatError } from '../lib/linkedChat.js';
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
  const behaviour = usePreferencesStore((s) => s.preferences.limitBehaviour);
  const limitNext = block.next;
  const creditReturned = block.creditReturned === true;
  const shared = usePreferencesStore((s) => s.shared);
  const hosts = usePresenceStore((s) => s.hosts);
  const pushError = useUiStore((s) => s.pushError);

  const [now, setNow] = useState(() => Date.now());
  const view = limitCardView(block, now, (at) => formatReset(at, now));
  const { resetsAt, pastReset, heading, sendLabel } = view;
  useEffect(() => {
    if (resetsAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, [resetsAt]);
  const providerId = harnessForModel(row.model);
  const controls = limitControls({
    now,
    resetsAt,
    currentAccountId: block.accountId ?? row.account?.id,
    currentProviderId: providerId,
    rows: accountRows(hosts, shared),
    overageBlocked: block.overageBlocked === true,
    limitNext,
    creditReturned,
    formatAt: (at) => formatReset(at, now),
  });

  // With one account there is no "next account": say what is true instead,
  // and offer to add one.
  const noNextAccount = limitNext === 'other_account' && controls.onlyAccount;
  const nextLine = noNextAccount
    ? 'This is your only account. Add another to carry on now, or wait for the reset.'
    : limitNextText(limitNext, creditReturned);

  const send = (): void => {
    getActiveWs()?.send({ type: 'chat.resume_now_request', chatId: row.chatId });
  };
  // Moving the chat is the way past the limit, so it re-sends the turn: Send
  // itself is waiting for a reset the new account or provider does not have.
  const chooseAccount = (accountId: string): void => {
    const ws = getActiveWs();
    ws?.send({ type: 'chat.account_request', chatId: row.chatId, preferredAccountId: accountId });
    send();
  };
  // spec/04 § Provider switches — another provider is a new chat linked to
  // this one. The draft's first message carries the request that met the
  // limit (still unanswered), for the user to read, edit and send.
  const moveToProvider = (target: string): void => {
    const model = getModelCatalog().models.find((m) => harnessForModel(m.id) === target);
    if (!model) {
      pushError(errorCopy.title('noModelAvailable'), { detail: target });
      return;
    }
    draftLinkedChat(row.chatId, model.id).then(openPath, (err: unknown) =>
      pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
    );
  };
  // The catalogue is how "Change provider" finds a model to move to; it is
  // fetched when that menu opens, not for every card.
  const loadCatalogue = (): void => {
    if (row.hostId !== '') void loadModels(row.hostId);
  };
  const chooseProvider = (target: string): void => moveToProvider(target);

  const btn = (key: 'account' | 'provider' | 'send'): string =>
    controls.main === key ? 'limit-btn limit-btn-main' : 'limit-btn';
  const disabledProps = (c: LimitControl): { 'aria-disabled'?: true; title?: string } =>
    c.enabled ? {} : { 'aria-disabled': true, title: c.reason };

  const extraUrl = EXTRA_USAGE_URLS[providerId] ?? EXTRA_USAGE_URL;
  return (
    <div className="msg msg-system rate-limit-bubble" data-testid="rate-limit-bar">
      <div className="content">
        <div className="limit-head">
          <p className="rate-limit-headline" data-testid="rate-limit-headline">
            {heading}
          </p>
          <button
            type="button"
            className="limit-retry"
            data-testid="rate-limit-retry-icon"
            aria-label="Retry now"
            title="Retry now"
            onClick={send}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M13.5 8a5.5 5.5 0 1 1-1.8-4.07M13.5 2.5v3h-3"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {resetsAt === null ? null : (
            <span
              className="limit-when"
              data-testid="rate-limit-countdown"
              title={formatResetDetail(resetsAt)}
            >
              {view.countdown}
            </span>
          )}
        </div>
        {pastReset ? (
          <p className="limit-unsent" data-testid="rate-limit-unsent">
            Message not sent
          </p>
        ) : null}
        {nextLine !== null ? (
          <p className="limit-unsent" data-testid="rate-limit-next">
            {nextLine}
            {noNextAccount ? (
              <>
                {' '}
                <Link to="/connect" data-testid="rate-limit-add-account">
                  Add an account
                </Link>
              </>
            ) : null}
          </p>
        ) : null}

        <div className="limit-actions">
          <button
            type="button"
            className={btn('send')}
            data-testid="rate-limit-send"
            data-enabled={controls.send.enabled ? 'true' : 'false'}
            {...disabledProps(controls.send)}
            onClick={() => {
              if (controls.send.enabled) send();
            }}
          >
            {sendLabel}
          </button>
          <LimitMenu
            kind="account"
            label="Continue on another account"
            control={controls.account}
            main={controls.main === 'account'}
            choose={chooseAccount}
          />
          <LimitMenu
            kind="provider"
            label="Change provider"
            control={controls.provider}
            main={controls.main === 'provider'}
            onOpen={loadCatalogue}
            choose={chooseProvider}
          />
          {controls.extraUsage.enabled ? (
            <a
              className="limit-btn"
              data-testid="rate-limit-extra-usage"
              data-enabled="true"
              href={extraUrl}
              target="_blank"
              rel="noreferrer"
            >
              Extra usage ↗
            </a>
          ) : (
            <span
              className="limit-btn"
              data-testid="rate-limit-extra-usage"
              data-enabled="false"
              aria-disabled="true"
              title={controls.extraUsage.reason}
            >
              Extra usage ↗
            </span>
          )}
          <label className="limit-auto">
            <span>Always, when a limit is hit:</span>
            <select
              aria-label="When a limit is hit"
              value={behaviour}
              onChange={(e) =>
                void patchShared('limit behaviour', {
                  limitBehaviour: LimitBehaviour.parse(e.target.value),
                })
              }
              data-testid="rate-limit-behaviour"
            >
              {LimitBehaviour.options.map((b) => (
                <option key={b} value={b}>
                  {LIMIT_BEHAVIOUR_LABELS[b]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
