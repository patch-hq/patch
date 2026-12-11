// What the usage-limit card says and offers, and which of it can help (spec/12 § A usage
// or rate limit). The same four controls are always drawn; one that cannot
// help is disabled with the reason, never hidden — a missing button reads as
// "this app can't do that", a greyed one says why not right now.

import {
  ACCOUNT_PROVIDERS,
  PROVIDERS,
  type ProviderAccountsKey,
  type ProviderId,
} from './providers.js';
import { refusingRateLimitScope } from './usageWindows.js';
import type { ClaudeBedrock, HostAccountEvent, LimitNext, OwedLimit } from './events.js';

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
  send: LimitControl;
  account: LimitControl & { options: { id: string; label: string }[] };
  provider: LimitControl & { options: { id: string; label: string }[] };
  extraUsage: LimitControl;
  /** True when no other account of this chat's provider is connected at all. */
  onlyAccount: boolean;
  /** The filled button: the first enabled of account, provider, send. */
  main: 'account' | 'provider' | 'send' | null;
}

export function limitControls(input: {
  now: number;
  resetsAt: number | null;
  /** The account the blocked turn ran on. */
  currentAccountId: string | undefined;
  /** The provider the chat runs on, from its model. */
  currentProviderId: string;
  rows: readonly AccountUsageRow[];
  /** How a reset instant reads on this surface. */
  formatAt(at: number): string;
  overageBlocked: boolean;
  /** What releases the pause (`chat.state.limitNext`). */
  limitNext?: 'resume_at_reset' | 'other_account' | 'switch_provider' | 'ask' | null;
  /** Credit is back for a chat that stopped for it. */
  creditReturned?: boolean;
}): LimitControls {
  const { now, resetsAt, rows } = input;
  const left = rows.filter((r) => refusingRateLimitScope(r.usage, now) === undefined);

  // Credit seen again overrides a reset still ahead: the account that came back
  // need not be the one whose window is counting down.
  const send: LimitControl =
    input.creditReturned !== true && resetsAt !== null && resetsAt > now
      ? { enabled: false, reason: `Available at ${input.formatAt(resetsAt)}` }
      : { enabled: true };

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

  // The user's own choices lead: Continue once credit is back, the provider
  // switch when that is the chosen behaviour (spec/10 § When an account hits a
  // limit). Otherwise the first control that can help.
  const main =
    input.creditReturned === true
      ? 'send'
      : input.limitNext === 'switch_provider' && provider.enabled
        ? 'provider'
        : account.enabled
          ? 'account'
          : provider.enabled
            ? 'provider'
            : send.enabled
              ? 'send'
              : null;
  return { send, account, provider, extraUsage, onlyAccount, main };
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

/** The text the card draws for a limit: its heading, its countdown and what happens next. */
export function limitCardView(
  limit: OwedLimit,
  now: number,
  formatAt: (at: number) => string,
): {
  resetsAt: number | null;
  pastReset: boolean;
  heading: string;
  countdown: string | null;
  sendLabel: 'Send' | 'Continue';
} {
  const creditReturned = limit.creditReturned === true;
  // Nothing said when nothing stated a reset: an invented one reads as a promise the limit has not made.
  // Epoch 0 is not a stated reset.
  const stated = limit.resetsAt ?? limit.resumeAt ?? null;
  const resetsAt = stated !== null && stated > 0 ? stated : null;
  const pastReset = resetsAt !== null && resetsAt <= now;
  const name = LIMIT_NAME[limit.scope as keyof typeof LIMIT_NAME] ?? LIMIT_NAME.unknown;
  const account = limit.accountLabel ? ` · ${limit.accountLabel}` : '';
  const heading = creditReturned
    ? `Credit available again${account}`
    : `${name.charAt(0).toUpperCase()}${name.slice(1)}${pastReset ? ' reset' : ''}${account}`;
  const countdown =
    resetsAt === null
      ? null
      : pastReset
        ? `${formatSpanShort(Math.max(1, now - resetsAt))} ago`
        : `Resets in ${formatSpanShort(resetsAt - now)} · ${formatAt(resetsAt)}`;
  return {
    resetsAt,
    pastReset,
    heading,
    countdown,
    sendLabel: creditReturned || limit.next === 'ask' ? 'Continue' : 'Send',
  };
}

/** What happens next, in one line, for a paused chat (spec/12 § A usage or rate limit). */
export function limitNextText(next: LimitNext | null, creditReturned: boolean): string | null {
  if (creditReturned) return 'Continue sends the message again.';
  switch (next) {
    case 'resume_at_reset':
      return 'Resumes on its own when the limit resets.';
    case 'other_account':
      return 'Continues on the next account with usage left.';
    case 'switch_provider':
      return 'Waiting for you to switch provider or send again.';
    case 'ask':
      return 'Out of credit. Nothing runs until you continue.';
    default:
      return null;
  }
}

/** What each pool is called when a person is told they have run out of it. */
export const LIMIT_NAME: Record<'session' | 'week' | 'unknown', string> = {
  session: 'session limit',
  week: 'weekly limit',
  unknown: 'usage limit',
};
