import type { AccountLedger, Pool } from './ledger.js';

/** The provider's own structured limit fields, as every backend maps them. */
export interface LimitSignal {
  kind?: string;
  status?: string;
  rateLimitType?: string;
}

/**
 * Is this account blocked now, from what the provider said? Only structured
 * data counts, never the wording of an error: a 529 or a burst 429 states no
 * account window and clears on the same account in seconds.
 */
export function isAccountExhausted(
  limit: LimitSignal | undefined,
  extra: { probeBlocked?: boolean } = {},
): boolean {
  if (limit !== undefined) {
    if (limit.kind === 'billing_error' || limit.kind === 'usage_limit_exceeded') return true;
    if (limit.status === 'rejected') return true;
    if (limit.status !== undefined) return false;
    if (
      limit.kind === 'rate_limit' &&
      (limit.rateLimitType === 'five_hour' || limit.rateLimitType === 'seven_day')
    ) {
      return true;
    }
  }
  return extra.probeBlocked === true;
}

/** What a provider refused an account with, as its backend maps it. */
export interface RefusalFacts extends LimitSignal {
  resetsAt?: number;
}

/**
 * The pool a refusal ran into. The two account windows are named by the
 * provider; billing needs a person; any other rejection (extra usage, "this
 * model requires usage credits") is the model's own credit, which no usage
 * reading measures.
 */
export function poolOfRefusal(limit: RefusalFacts | undefined): Pool {
  if (limit === undefined || limit.kind === 'usage_limit_exceeded') return 'unscoped';
  if (limit.kind === 'billing_error') return 'account';
  const type = limit.rateLimitType?.toLowerCase() ?? '';
  if (type.includes('five_hour') || type.includes('session')) return 'session';
  if (type.includes('seven_day') || type.includes('week')) return 'week';
  return limit.status === 'rejected' || limit.kind === 'rate_limit' ? 'credits' : 'unscoped';
}

/**
 * Record in the ledger that a turn or call on `model` was refused on this
 * account. A refusal that states no reset is held for `holdMs` where the
 * provider has no usage readings to lift it. Returns false when the ledger
 * already knew.
 */
export function recordRefusal(
  ledger: AccountLedger,
  accountId: string,
  message: string,
  limit: RefusalFacts | undefined,
  holdMs?: number,
  model?: string,
): boolean {
  const pool = poolOfRefusal(limit);
  const known = ledger.blocking(accountId, model);
  if (
    known !== undefined &&
    known.pool === pool &&
    (limit?.resetsAt === undefined || limit.resetsAt === known.until)
  ) {
    return false;
  }
  const until = limit?.resetsAt ?? (holdMs !== undefined ? Date.now() + holdMs : undefined);
  ledger.mark(accountId, {
    kind: pool === 'account' ? 'out' : 'limit',
    pool,
    ...(pool === 'credits' && model !== undefined ? { model } : {}),
    source: 'refusal',
    reason: message.slice(0, 200),
    ...(until !== undefined ? { until } : {}),
  });
  return true;
}
