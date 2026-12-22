import type { LedgerEntry } from './ledger.js';

/**
 * What a host tells the server of a spent account: a refusal or a cap. A usage
 * reading is not a refusal; the server reads it from the account's usage.
 */
export function refusalField(entry: LedgerEntry | undefined) {
  if (entry === undefined || entry.source === 'reading') return {};
  return {
    refusal: {
      kind: entry.kind === 'out' ? ('out' as const) : ('limit' as const),
      ...(entry.until !== undefined ? { until: entry.until } : {}),
      message: entry.reason || 'refused',
      at: entry.at,
    },
  };
}
