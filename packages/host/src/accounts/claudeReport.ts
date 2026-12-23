// The `host.account` report for Claude: every stored account, plus top-level fields mirroring the active one.

import type { ClaudeStoredAccount } from '@patch/auth';
import { CLAUDE_BACKEND_ID, type HostAccountEvent, type RateLimitWindow } from '@patch/wire';
import type { LedgerEntry } from './ledger.js';
import { refusalField } from './refusalReport.js';
import type { AccountUsageTracker } from '../accountUsage.js';
import { organizationOf } from './claudeHeld.js';

type Usage = {
  session?: RateLimitWindow;
  week?: RateLimitWindow;
  overage?: RateLimitWindow;
  at?: number;
};

/** One account's usage as the wire carries it; absent when nothing has been read, so a surface does not draw an empty gauge. */
function usageOn(entry: ReturnType<AccountUsageTracker['get']>): Usage | undefined {
  if (!entry) return undefined;
  const { session, week, overage } = entry.reading.windows;
  if (session === undefined && week === undefined && overage === undefined) return undefined;
  return {
    ...(session ? { session } : {}),
    ...(week ? { week } : {}),
    ...(overage ? { overage } : {}),
    at: entry.reading.at,
  };
}

export function buildClaudeReport(c: {
  hostId: string;
  store: { accounts: ClaudeStoredAccount[]; activeAccountId: string | null };
  /** Whether the active account's credential works. */
  connected: boolean;
  credentialError: HostAccountEvent['credentialError'] | undefined;
  usageOf: (accountId: string) => ReturnType<AccountUsageTracker['get']>;
  spent: readonly LedgerEntry[];
  signInError: (accountId: string) => string | undefined;
  startsOn: string | undefined;
}): HostAccountEvent {
  const { store } = c;
  const activeId = store.activeAccountId ?? undefined;
  const activeAccount = activeId ? store.accounts.find((a) => a.id === activeId) : undefined;
  const activeUsage = activeId ? usageOn(c.usageOf(activeId)) : undefined;
  return {
    type: 'host.account',
    hostId: c.hostId,
    backendId: CLAUDE_BACKEND_ID,
    connected: c.connected,
    accountEmail: activeAccount?.held?.email ?? activeAccount?.credential?.email ?? null,
    ...(activeUsage ? { usage: activeUsage } : {}),
    accounts: store.accounts.map((a) => {
      const refusal = refusalField(c.spent.find((e) => e.accountId === a.id));
      if (a.bedrock !== undefined) {
        // Never probed (a probe would be a paid call): its spend is the
        // server's, so only the profile's sign-in and a refusal are this host's.
        const error = c.signInError(a.id);
        return {
          id: a.id,
          label: a.label,
          connected: error === undefined,
          ...(error !== undefined ? { error } : {}),
          accountEmail: null,
          ...refusal,
        };
      }
      const usage = usageOn(c.usageOf(a.id));
      return {
        id: a.id,
        label: a.label,
        connected: a.id === activeId ? c.connected : a.credential !== null || a.held !== undefined,
        accountEmail: a.held?.email ?? a.credential?.email ?? null,
        ...(organizationOf(a) !== undefined ? { organizationId: organizationOf(a)! } : {}),
        ...(usage ? { usage } : {}),
        ...refusal,
      };
    }),
    ...(c.startsOn !== undefined ? { activeAccountId: c.startsOn } : {}),
    ...(c.credentialError ? { credentialError: c.credentialError } : {}),
  };
}
