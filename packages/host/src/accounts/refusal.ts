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
