// The one relative-time format, for every surface. A column that stays RELATIVE for every
// row never switches to an absolute date partway down, which the version panel relies on: a column that stays RELATIVE for every row never switches to an
// absolute date partway down, so "deployed 8d ago" sitting next to "started 2h
// ago" reads as the discrepancy it is. That contrast is the whole diagnostic — an
// absolute date on one row would bury it.

export interface RelativeTimeOptions {
  /**
   * Rendered for a timestamp in the future. Jobs mean "not yet run"
   * (`scheduled`); build timestamps mean trivial clock skew (`just now`).
   */
  futureLabel?: string;
  /** Injected for deterministic tests. */
  now?: number;
  /** `ago` reads `5m ago`, `compact` reads `5m` (`now` under a minute) for a row's narrow slot. */
  style?: 'ago' | 'compact';
}

const STEPS: readonly (readonly [limit: number, unit: number, suffix: string])[] = [
  [3_600_000, 60_000, 'm'],
  [86_400_000, 3_600_000, 'h'],
  [7 * 86_400_000, 86_400_000, 'd'],
  [30 * 86_400_000, 7 * 86_400_000, 'w'],
  [365 * 86_400_000, 30 * 86_400_000, 'mo'],
  [Infinity, 365 * 86_400_000, 'y'],
];

export function relativeTime(ms: number, opts: RelativeTimeOptions = {}): string {
  const delta = (opts.now ?? Date.now()) - ms;
  if (delta < 0) return opts.futureLabel ?? 'scheduled';
  const compact = opts.style === 'compact';
  if (delta < 60_000) return compact ? 'now' : 'just now';
  const [, unit, suffix] = STEPS.find(([limit]) => delta < limit)!;
  return `${Math.floor(delta / unit)}${suffix}${compact ? '' : ' ago'}`;
}

/**
 * Same, for an ISO instant. Returns the `never` sentinel for null/undefined —
 * "we have no timestamp" must never render as a plausible-looking time.
 */
export function relativeIso(
  iso: string | null | undefined,
  opts: RelativeTimeOptions & { neverLabel?: string } = {},
): string {
  if (!iso) return opts.neverLabel ?? 'never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'unknown';
  return relativeTime(ms, { futureLabel: 'just now', ...opts });
}
