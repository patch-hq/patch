// OutOfUsageBanner — shown in EVERY chat on a host with no credit left
// anywhere.
//
// The limit bubble under a message speaks for one parked turn: it is the reply
// that is not coming, in the conversation where you were waiting for it. This
// answers a different question, and one nobody was being told the answer to —
// is there any credit left on this host AT ALL?
//
// When there is not, nothing on that host can run. Not this chat, not the
// twenty others, not the cron jobs that will fire into them and park. A person
// who does not know that keeps typing into chats that will never answer, which
// is exactly what happened on 2026-09-11: every account spent, every chat
// silently parked, and the only clue was inside whichever chat you happened to
// have open.
//
// So it is chrome, not a message, and it is per HOST — the same rule as
// `ClaudeDisconnectedBanner`, because credit is a property of the host's
// accounts and says nothing about a chat running on a different host.
//
// It is a warning colour rather than an error one on purpose: nothing is
// broken, and it comes back on its own at a time this says.

import { useEffect, useState, type JSX } from 'react';
import { OpenableLink } from './OpenableLink.js';
import {
  backendIdForModel,
  harnessForModel,
  accountServesModel,
  providerLabelForModel,
  errorCopy,
} from '@patch/wire';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { getModelCatalog, loadModels } from '../lib/models.js';
import { useUiStore } from '../stores/uiStore.js';
import { limitControls } from '../lib/limitControls.js';
import { accountRows } from './UsagePopover.js';
import { LimitMenu } from './LimitMenu.js';
import { draftLinkedChat, linkedChatError } from '../lib/linkedChat.js';
import {
  formatDurationWords,
  formatReset,
  formatResetDetail,
  hostOutage,
  listLabels,
} from '../lib/usage.js';
import { openPath } from '../lib/open.js';

export function OutOfUsageBanner({
  hostId,
  model,
  chatId,
}: {
  hostId: string | null;
  model?: string;
  /** With it, the banner can offer to move this chat to the other provider. */
  chatId?: string;
}): JSX.Element | null {
  const account = usePresenceStore((s) =>
    hostId ? (s.hosts[hostId]?.accounts[backendIdForModel(model)] ?? null) : null,
  );
  // The countdown has to count. Ten seconds is under the minute it renders, so
  // the figure is never visibly stale, and it costs one render.
  const [now, setNow] = useState(() => Date.now());
  const pushError = useUiStore((s) => s.pushError);
  const outage = hostOutage((account?.accounts ?? []).filter((a) => accountServesModel(a, model)));
  // Every other connected provider with usage left: the same options the
  // limit card's "Change provider" menu lists.
  const shared = usePreferencesStore((s) => s.shared);
  const hosts = usePresenceStore((s) => s.hosts);
  const providerControl = limitControls({
    now,
    resetsAt: null,
    currentAccountId: undefined,
    currentProviderId: model === undefined ? '' : harnessForModel(model),
    rows: accountRows(hosts, shared),
    overageBlocked: false,
  }).provider;
  const wantsCatalogue = outage !== null && providerControl.enabled && chatId !== undefined;
  useEffect(() => {
    if (wantsCatalogue && hostId) void loadModels(hostId);
  }, [wantsCatalogue, hostId]);
  // spec/04 § Provider switches — another provider is a new chat linked to
  // this one, its drafted first message carrying the request that met the limit.
  const sendSwitch = (providerId: string): void => {
    if (chatId === undefined) return;
    const target = getModelCatalog().models.find((m) => harnessForModel(m.id) === providerId);
    if (!target) {
      pushError(errorCopy.title('noModelAvailable'), { detail: providerId });
      return;
    }
    draftLinkedChat(chatId, target.id).then(openPath, (err: unknown) =>
      pushError(errorCopy.title('linkedChatFailed'), { detail: linkedChatError(err) }),
    );
  };
  const soonestAt = outage?.soonest?.resetsAt;
  useEffect(() => {
    if (soonestAt === undefined) return;
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, [soonestAt]);

  if (!outage) return null;
  // A host that is not signed in at all is the disconnected banner's story;
  // `hostOutage` already refuses that case, and this is the belt to its braces.
  if (account !== null && !account.connected) return null;

  const labels = listLabels(outage.accounts.map((a) => a.label));
  const soonest = outage.soonest;

  return (
    <div className="out-of-usage-banner" data-testid="out-of-usage-banner" role="alert">
      <span className="dot" aria-hidden />
      <span>
        Out of usage on <strong data-testid="out-of-usage-accounts">{labels}</strong>
        {outage.accounts.length > 1 ? ' accounts' : ''}.{' '}
        {soonest?.resetsAt !== undefined ? (
          <span data-testid="out-of-usage-reset" title={formatResetDetail(soonest.resetsAt)}>
            {soonest.label} resets at {formatReset(soonest.resetsAt, now)}
            {soonest.resetsAt > now ? ` (${formatDurationWords(soonest.resetsAt - now)})` : ''}.
          </span>
        ) : (
          // NO FALLBACK on the time: an invented reset is worse than none,
          // because the whole value of this banner is knowing when to come back.
          <span data-testid="out-of-usage-reset">
            {providerLabelForModel(model)} gave no reset time.
          </span>
        )}{' '}
        <OpenableLink opens={{ kind: 'settings', page: 'providers' }}>Usage</OpenableLink>
      </span>
      {chatId !== undefined && (
        <span className="out-of-usage-switch">
          <LimitMenu
            kind="provider"
            label="Change provider"
            control={providerControl}
            className="out-of-usage-switch-btn"
            choose={(id) => sendSwitch(id)}
          />
        </span>
      )}
    </div>
  );
}
