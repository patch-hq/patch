// What the usage-limit card says and offers (spec/12 § A usage or rate limit). Web and phone draw the same
// card from `limitCardView`: a control that cannot do anything now is not drawn.

import {
  ACCOUNT_PROVIDERS,
  PROVIDERS,
  type ProviderAccountsKey,
  type ProviderId,
} from './providers.js';
import { refusingRateLimitScope } from './usageWindows.js';
import type { ClaudeBedrock, HostAccountEvent, OwedLimit } from './events.js';

/** An account of the shared settings, as far as the rows need. */
export interface SharedAccount {
  id: string;
  label: string;
  connected: boolean;
  email?: string | undefined;
  kind?: string | undefined;
  bedrock?: ClaudeBedrock | undefined;
  auto?: boolean | undefined;
}

export interface AccountUsageRow {
  key: string;
  /** The provider the account belongs to (`claude`, `codex`). */
  providerId: ProviderId;
  /** The shared account's id. */
  accountId: string;
  /** The account's own label, without the backend prefix. */
  label: string;
  /** The backend's name in words — `Claude`, `Codex`. */
  backend: string;
  /** The account's email, when the sign-in reported one. */
  email?: string;
  title: string;
  usage: HostAccountEvent['usage'];
  /** A Claude on Amazon Bedrock account: its spend against its cap is its usage. */
  bedrock?: ClaudeBedrock;
  /** In the order (spec/10 § Choosing an account); absent reads as on. */
  auto?: boolean;
}

/** Each shared subscription account once; hosts only supply its usage readings. */
export function accountRows(
  hosts: Readonly<
    Record<
      string,
      { accounts: Readonly<Record<string, Pick<HostAccountEvent, 'accounts'> | undefined>> }
    >
  >,
  shared: { secrets: Partial<Record<ProviderAccountsKey, readonly SharedAccount[]>> } | null,
): AccountUsageRow[] {
  if (shared === null) return [];
  const rows: AccountUsageRow[] = [];
  for (const p of ACCOUNT_PROVIDERS) {
    const { backendId, id: providerId, label: backend } = p;
    const accounts = shared.secrets[p.accountsKey] ?? [];
    for (const account of accounts) {
      if (!account.connected || ('kind' in account && account.kind === 'apiKey')) continue;
      let usage: HostAccountEvent['usage'];
      let readAt = -1;
      for (const host of Object.values(hosts)) {
        const summary = host.accounts[backendId]?.accounts?.find((a) => a.id === account.id);
        const at = summary?.usage?.at ?? 0;
        if (summary?.usage && at > readAt) {
          usage = summary.usage;
          readAt = at;
        }
      }
      rows.push({
        key: `${backendId}:${account.id}`,
        providerId,
        accountId: account.id,
        label: account.label,
        backend,
        ...(account.email ? { email: account.email } : {}),
        title: account.label,
        usage,
        ...('bedrock' in account && account.bedrock ? { bedrock: account.bedrock } : {}),
        ...('auto' in account && account.auto !== undefined ? { auto: account.auto } : {}),
      });
    }
  }
  return rows;
}

export interface LimitControl {
  enabled: boolean;
  /** Why it is disabled; undefined when enabled. */
  reason?: string;
}

export interface LimitControls {
  account: LimitControl & { options: { id: string; label: string }[] };
  provider: LimitControl & { options: { id: string; label: string }[] };
  extraUsage: LimitControl;
  /** True when no other account of this chat's provider is connected at all. */
  onlyAccount: boolean;
}

/** What could be moved to now: the other accounts and providers with usage left, and whether extra usage would help. */
export function limitControls(input: {
  now: number;
  /** The account the blocked turn ran on. */
  currentAccountId: string | undefined;
  /** The provider the chat runs on, from its model. */
  currentProviderId: string;
  rows: readonly AccountUsageRow[];
  overageBlocked: boolean;
}): LimitControls {
  const { now, rows } = input;
  const left = rows.filter((r) => refusingRateLimitScope(r.usage, now) === undefined);

  const sameProvider = rows.filter((r) => r.providerId === input.currentProviderId);
  const onlyAccount = !sameProvider.some((r) => r.accountId !== input.currentAccountId);
  const otherProviderConnected = rows.some((r) => r.providerId !== input.currentProviderId);

  const accountOptions = left
    .filter(
      (r) => r.providerId === input.currentProviderId && r.accountId !== input.currentAccountId,
    )
    .map((r) => ({ id: r.accountId, label: r.label }));
  const account = accountOptions.length
    ? { enabled: true, options: accountOptions }
    : {
        enabled: false,
        reason: onlyAccount
          ? 'Only one account is connected. Add another to continue now'
          : 'No other account has usage left',
        options: accountOptions,
      };

  const providerOptions = PROVIDERS.filter(
    (p) => p.id !== input.currentProviderId && left.some((r) => r.providerId === p.id),
  ).map((p) => ({ id: p.id as string, label: p.label }));
  const provider = providerOptions.length
    ? { enabled: true, options: providerOptions }
    : {
        enabled: false,
        reason: otherProviderConnected
          ? 'No other provider has usage left'
          : 'No other provider is connected. Connect one to continue now',
        options: providerOptions,
      };

  const extraUsage: LimitControl = input.overageBlocked
    ? { enabled: true }
    : { enabled: false, reason: 'Extra usage is already on' };

  return { account, provider, extraUsage, onlyAccount };
}

/** `16 min`, `2 h 5 min`, `3 d 4 h` — the compact span the card's corner uses. */
export function formatSpanShort(ms: number): string {
  const totalMin = Math.max(1, Math.floor(ms / 60_000));
  if (totalMin < 60) return `${totalMin} min`;
  const hours = Math.floor(totalMin / 60);
  if (hours < 24) return totalMin % 60 === 0 ? `${hours} h` : `${hours} h ${totalMin % 60} min`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days} d` : `${days} d ${hours % 24} h`;
}

/** What each pool is called when a person is told they have run out of it. */
export const LIMIT_NAME: Record<'session' | 'week' | 'unknown', string> = {
  session: 'session limit',
  week: 'weekly limit',
  unknown: 'usage limit',
};

/**
 * The one usage-limit card, the same words and the same buttons on web and phone: what ran out and on which
 * account, when it is back, one line on what happens next, and only the buttons that can do something now.
 * A chat has two modes (spec/10 § Choosing an account): Automatic walks the accounts by itself, and one pinned to an
 * account waits for that account. Nothing here needs pressing for the chat to carry on.
 */
export interface LimitCardView {
  heading: string;
  countdown: string | null;
  /** What happens next, in one line. */
  next: string;
  /** Pinned chats only: the accounts with usage left the chat can be moved to, each a plain statement of the change. */
  moves: { id: string; label: string; text: string }[];
  /** Other providers with usage left: a new chat linked to this one. */
  providers: { id: string; label: string }[];
  /** Extra usage is the way past the limit and a link to it helps. */
  extraUsage: boolean;
}

export function limitCardView(input: {
  limit: OwedLimit;
  now: number;
  /** How a reset instant reads on this surface. */
  formatAt(at: number): string;
  /** The chat's own account when a person chose one for it; null for Automatic. */
  pinnedAccountId: string | null;
  /** The provider the chat runs on, from its model. */
  currentProviderId: string;
  rows: readonly AccountUsageRow[];
}): LimitCardView {
  const { limit, now } = input;
  // Nothing said when nothing stated a reset: an invented one reads as a promise the limit has not made.
  // Epoch 0 is not a stated reset.
  const stated = limit.resetsAt ?? limit.resumeAt ?? null;
  const resetsAt = stated !== null && stated > 0 ? stated : null;
  const pastReset = resetsAt !== null && resetsAt <= now;
  const name = LIMIT_NAME[limit.scope as keyof typeof LIMIT_NAME] ?? LIMIT_NAME.unknown;
  const account = limit.accountLabel ? ` · ${limit.accountLabel}` : '';
  const controls = limitControls({
    now,
    currentAccountId: limit.accountId,
    currentProviderId: input.currentProviderId,
    rows: input.rows,
    overageBlocked: limit.overageBlocked === true,
  });
  const pinned = input.pinnedAccountId !== null;
  const pinnedName =
    input.rows.find((r) => r.accountId === input.pinnedAccountId)?.label ?? limit.accountLabel;
  const next = pastReset
    ? 'Credit is back. Carrying on now.'
    : pinned
      ? `This chat stays on ${pinnedName ?? 'its account'} and carries on by itself when it has credit again.`
      : 'Carries on by itself on the first account with credit.';
  return {
    heading: `${name.charAt(0).toUpperCase()}${name.slice(1)}${account}`,
    countdown:
      resetsAt === null
        ? null
        : pastReset
          ? null
          : `Resets in ${formatSpanShort(resetsAt - now)} · ${input.formatAt(resetsAt)}`,
    next,
    moves: pinned
      ? controls.account.options.map((o) => ({
          ...o,
          text: `Move this chat to ${o.label}`,
        }))
      : [],
    providers: controls.provider.options,
    extraUsage: controls.extraUsage.enabled,
  };
}
