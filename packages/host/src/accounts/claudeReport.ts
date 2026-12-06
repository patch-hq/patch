// The `host.account` report for the Claude backend (spec/10 § Backend
// credentials): every stored account, and the top-level fields mirroring the
// active one for a surface that predates multiple accounts.

import type { ClaudeStoredAccount } from '@patch/auth';
import { CLAUDE_BACKEND_ID, type HostAccountEvent, type RateLimitWindow } from '@patch/wire';
import type { AccountRotation } from '../accountFailover.js';
import type { AccountUsageTracker } from '../accountUsage.js';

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
  spent: ReturnType<AccountRotation['snapshot']>;
  signInError: (accountId: string) => string | undefined;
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
    accountEmail: activeAccount?.credential?.email ?? null,
    ...(activeUsage ? { usage: activeUsage } : {}),
    accounts: store.accounts.map((a) => {
      const spent = c.spent.find((e) => e.accountId === a.id);
      const refusal = spent
        ? {
            refusal: {
              kind: spent.kind,
              ...(spent.until !== undefined ? { until: spent.until } : {}),
              message: spent.reason || 'refused',
              at: spent.at,
            },
          }
        : {};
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
        connected: a.id === activeId ? c.connected : a.credential !== null,
        accountEmail: a.credential?.email ?? null,
        ...(a.credential?.organizationId !== undefined
          ? { organizationId: a.credential.organizationId }
          : {}),
        ...(usage ? { usage } : {}),
        ...refusal,
      };
    }),
    ...(activeId !== undefined ? { activeAccountId: activeId } : {}),
    ...(c.credentialError ? { credentialError: c.credentialError } : {}),
  };
}
