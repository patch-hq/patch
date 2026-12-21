// Turning an account's limit figures into something a person can read.
//
// One module, because the same three facts — which pool, how full, when it
// clears — have to read identically in Settings, above a blocked composer, and
// in the compact line beside the model name. When they were written separately
// they disagreed: the sidebar said "paused — resuming 10:40", Settings said
// "blocked, — · resets Wed 17:58", and the transcript said "your session limit
// resets 9:40am (UTC)", all about the same account at the same moment.
//
// TIME IS RENDERED IN THE READER'S ZONE, ALWAYS. Anthropic states resets in
// UTC prose; patch holds them as ms-epoch and formats locally, with the UTC
// alongside on hover. Two clocks in one sentence with neither labelled is how
// "9:40am" and "17:58" came to be on screen together with nothing saying that
// one of them was an hour out and the other five days stale. (The offset is
// not a constant to hard-code, either: British Summer Time ends on Sunday 25
// October 2026, after which the two agree.)

import { formatDateTime, formatWhen } from './formatDateTime.js';
import {
  SCOPE_LABEL,
  SCOPE_ORDER,
  blockingScope,
  formatAgo,
  formatUtilization,
  type AccountUsage,
} from '@patch/client';

/** A reset instant: the time alone today, otherwise `17 Dec 10:16`. */
export function formatReset(at: number, now: number = Date.now()): string {
  return formatWhen(at, now);
}

/** An instant with its full date, for tooltips and sentences: `17 Dec 10:16`. */
export function formatResetDetail(at: number, now: number = Date.now()): string {
  return formatDateTime(at, now);
}

/** Compact local reset: the time alone today, otherwise `17 Dec 10:16`. */
export function formatResetLocal(at: number, now: number = Date.now()): string {
  return formatWhen(at, now);
}

/** Plain words for a window that has stopped work: no provider status codes. */
export function describeLimitReached(
  providerLabel: string,
  resetsAt: number | undefined,
  now: number = Date.now(),
): string {
  return resetsAt !== undefined
    ? `This ${providerLabel} account has no usage left until ${formatResetLocal(resetsAt, now)}`
    : `This ${providerLabel} account has no usage left`;
}

/**
 * Where a person turns extra usage on.
 *
 * Patch cannot flip it — it is an Anthropic account setting, and pretending
 * otherwise would be a button that lies. This is the page Claude Code itself
 * points at in the message it prints when the overflow refuses.
 */
export const EXTRA_USAGE_URL = 'https://claude.ai/settings/usage';

/** Anthropic's reason code for an account that never bought the add-on. */
export const OVERAGE_DISABLED_REASON = 'org_level_disabled_until';
/** Anthropic's reason code when organisation policy prevents the add-on. */
export const OVERAGE_ORG_DISABLED_REASON = 'org_level_disabled';

/**
 * Extra usage being off, in the ONE sentence patch uses for it everywhere.
 *
 * It is a setting nobody switched on, not a fault and not a spend: the account
 * is healthy and the overflow pool simply does not exist. Said once, here,
 * because it appears both in Settings and above a blocked composer, and two
 * different sentences for one state read as two different states. It does not
 * say "for this organisation" — Anthropic's code is org-scoped, but a personal
 * subscription has no organisation that did anything, and the sentence read as
 * an accusation about an account that was fine.
 */
export const EXTRA_USAGE_OFF_TEXT = 'Extra usage: disabled';
export const EXTRA_USAGE_ORG_DISABLED_TEXT = 'Extra usage: disabled by organisation';

/** The same wording as a standalone sentence, for a tooltip. */
export const EXTRA_USAGE_OFF_SENTENCE = `${EXTRA_USAGE_OFF_TEXT}.`;

/**
 * The single line that goes next to a chat — the fullest pool, or the refusal.
 *
 * Deliberately ONE line: it sits in chrome, and a reader glancing at it wants
 * "am I about to run out", not a table. Returns null when nothing has been
 * read yet, so the caller renders nothing rather than an empty gauge that
 * looks like zero usage.
 */
export function summariseUsage(
  usage: AccountUsage | undefined,
  now: number = Date.now(),
): { text: string; title: string; level: 'ok' | 'warn' | 'blocked'; fraction: number } | null {
  if (!usage) return null;
  const present = SCOPE_ORDER.filter((s) => usage[s] !== undefined);
  if (present.length === 0) return null;

  const blocking = blockingScope(usage, now);
  const detail = present
    .map((s) => {
      const w = usage[s]!;
      const state =
        w.status === 'allowed'
          ? ''
          : w.status === 'allowed_warning'
            ? ' · nearing limit'
            : s === 'overage'
              ? ' · unavailable'
              : ' · blocked';
      const reset =
        w.resetsAt !== undefined ? ` · resets ${formatResetLocal(w.resetsAt, now)}` : '';
      return `${SCOPE_LABEL[s]} ${formatUtilization(w)} used${state}${reset}`;
    })
    .join('\n');

  if (blocking) {
    const w = usage[blocking]!;
    const reset =
      w.resetsAt !== undefined ? ` · back ${formatReset(w.resetsAt, now)}` : ' · no reset given';
    return {
      text: `${SCOPE_LABEL[blocking]} limit reached${reset}`,
      title: detail,
      level: 'blocked',
      fraction: 1,
    };
  }

  // Not blocked: report the pool that will stop work first. A pool Anthropic
  // itself is warning about comes before one that is merely fuller, and a pool
  // with no figure loses to one that has a figure rather than reading as empty.
  const warned = present.filter((s) => usage[s]?.status === 'allowed_warning');
  const candidates = warned.length > 0 ? warned : present;
  const worst = candidates.reduce((acc, s) =>
    (usage[s]?.utilization ?? -1) > (usage[acc]?.utilization ?? -1) ? s : acc,
  );
  const w = usage[worst]!;
  const level = warned.length > 0 || (w.utilization ?? 0) >= 0.8 ? 'warn' : 'ok';
  return {
    text: `${SCOPE_LABEL[worst]} ${formatUtilization(w)} used`,
    title: detail,
    level,
    fraction: w.utilization ?? 0,
  };
}

/** `Updated 2 min ago` — the same, where the line needs to say it is a reading. */
export function formatReadAt(at: number | undefined, now: number = Date.now()): string | null {
  const ago = formatAgo(at, now);
  return ago === null ? null : `Updated ${ago}`;
}

/**
 * "work and Default", "work, Default and personal" — a list a person reads
 * rather than a comma-joined dump.
 */
export function listLabels(labels: readonly string[]): string {
  if (labels.length === 0) return '';
  if (labels.length === 1) return labels[0]!;
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]!}`;
}

/**
 * Where the other accounts stand, in plain words — the routing strategy is a
 * Settings concern and "1 of 2 accounts out" never said what to expect.
 * "Another account is still available." / "All 3 accounts are out. The first
 * is back at 14:00 (personal)." Empty when there is nothing to add: a single
 * account that is out is the headline already.
 */
export function routingSentence(
  r: {
    accounts: number;
    exhausted: number;
    nextResetsAt?: number;
    nextLabel?: string;
  },
  now: number = Date.now(),
): string {
  if (r.exhausted < r.accounts) {
    const left = r.accounts - r.exhausted;
    return left === 1
      ? 'Another account is still available.'
      : `${left} other accounts are still available.`;
  }
  if (r.accounts === 1) return '';
  const next =
    r.nextResetsAt === undefined
      ? ''
      : ` The first is back ${formatReset(r.nextResetsAt, now)}${r.nextLabel ? ` (${r.nextLabel})` : ''}.`;
  return `All ${r.accounts} accounts are out.${next}`;
}
