// When an update is tried, retried or given up on. Pure functions over the record, so the
// rules are one table and one test, not a clock scattered across timers.

import { UPDATE_STUCK_AFTER_MS } from '@patch/wire';
import type { UpdateCode, UpdateOutcome, UpdateRecord } from './record.js';

/** The wait after the 1st, 2nd, 3rd and 4th failed attempt at one version; the 5th is the last. */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** A build still being published is asked about sooner, for as long as it takes. */
const PENDING_RETRY_MS = 2 * 60_000;
/** Transient failures of one version stop being retried after this many. */
export const MAX_ATTEMPTS = 5;
/** How often the server is asked for a newer build when nothing else prompts it. */
export const CHECK_INTERVAL_MS = 10 * 60_000;

const PERMANENT: ReadonlySet<UpdateCode> = new Set([
  'signature',
  'target',
  'selfcheck',
  'probation',
]);

export interface Failure {
  code: UpdateCode;
  message: string;
  /** `rolled-back` when the new build was installed and then taken back. */
  result?: 'failed' | 'rolled-back';
}

/** Retrying cannot change the answer for a signature, target or self-check failure, nor for a build that was put back: that version is rejected, and only a newer one or a person pressing Update tries again. */
export function kindOf(code: UpdateCode, attempts: number): 'transient' | 'permanent' {
  if (PERMANENT.has(code)) return 'permanent';
  if (code === 'artifact-pending') return 'transient';
  return attempts >= MAX_ATTEMPTS ? 'permanent' : 'transient';
}

/** The record after a new `wanted` is seen: a different version starts its history again. */
export function withWanted(rec: UpdateRecord, version: string | undefined): UpdateRecord {
  if (rec.wanted === version) return rec;
  const { wanted: _w, since: _s, nextRetryAt: _n, outcome: _o, ...rest } = rec;
  return {
    ...rest,
    ...(version !== undefined ? { wanted: version } : {}),
    attempts: 0,
  } as UpdateRecord;
}

/** An attempt at `version` ended in `failure`. */
export function afterFailure(
  rec: UpdateRecord,
  attemptId: string,
  version: string,
  failure: Failure,
  now: number,
): UpdateRecord {
  // A build not yet published is not a failed attempt: it neither counts nor runs out.
  const pending = failure.code === 'artifact-pending';
  const attempts = pending ? rec.attempts : rec.attempts + 1;
  const kind = kindOf(failure.code, attempts);
  const { attempt: _a, nextRetryAt: _n, ...rest } = rec;
  return {
    ...rest,
    attempts,
    since: rec.since ?? now,
    ...(kind === 'transient'
      ? {
          nextRetryAt:
            now +
            (pending
              ? PENDING_RETRY_MS
              : (BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] as number)),
        }
      : {}),
    outcome: {
      attemptId,
      version,
      at: now,
      result: failure.result ?? 'failed',
      kind,
      code: failure.code,
      message: failure.message,
    },
  };
}

/** The host that an attempt brought up has finished starting: the attempt succeeded. */
export function afterSuccess(rec: UpdateRecord, version: string, now: number): UpdateRecord {
  const a = rec.attempt;
  if (a?.to !== version) return rec;
  const { attempt: _a, since: _s, nextRetryAt: _n, ...rest } = rec;
  return {
    ...rest,
    attempts: 0,
    ...(rec.wanted === version ? { wanted: undefined } : {}),
    outcome: {
      attemptId: a.id,
      version,
      at: now,
      result: 'succeeded',
      message: `updated ${a.from} → ${version}`,
    },
  };
}

/** A call is open, so the update waits for it to end (and is tried then, not on a timer). */
export function afterHold(
  rec: UpdateRecord,
  attemptId: string,
  version: string,
  now: number,
): UpdateRecord {
  const { nextRetryAt: _n, ...rest } = rec;
  return {
    ...rest,
    since: rec.since ?? now,
    outcome: {
      attemptId,
      version,
      at: now,
      result: 'held',
      code: 'call',
      message: 'a call is open',
    },
  };
}

/** Whether an unprompted check may start an attempt now. A person pressing Update ignores this. A hold ends when the call does, so it is always due: whatever holds it is checked first. */
export function retryDue(rec: UpdateRecord, now: number): boolean {
  const o = rec.outcome;
  if (!o || o.version !== rec.wanted) return true;
  if (o.result === 'failed' || o.result === 'rolled-back') {
    return o.kind === 'transient' && rec.nextRetryAt !== undefined && now >= rec.nextRetryAt;
  }
  return true;
}

/** How the update chats asked for ended, once it has. */
export function askedOutcome(rec: UpdateRecord): UpdateOutcome | undefined {
  const { asked, attempt, outcome: o } = rec;
  if (!asked || attempt || !o || o.at < asked.at) return undefined;
  return o.result === 'held' || o.code === 'artifact-pending' ? undefined : o;
}

/** An update chats asked for that has neither begun nor ended: it goes when it can, whatever the schedule says. */
export function askedWaits(rec: UpdateRecord): boolean {
  return rec.asked !== undefined && !rec.attempt && askedOutcome(rec) === undefined;
}

/** The record once `chatIds` have their answer. */
export function withoutAskers(rec: UpdateRecord, chatIds: readonly string[]): UpdateRecord {
  const { asked, ...rest } = rec;
  const left = asked?.chatIds.filter((id) => !chatIds.includes(id)) ?? [];
  return left.length > 0 ? { ...rest, asked: { chatIds: left, at: asked!.at } } : rest;
}

export function isStuck(rec: UpdateRecord, now: number): boolean {
  return rec.since !== undefined && now - rec.since >= UPDATE_STUCK_AFTER_MS;
}

/** The next moment anything about the update changes without being asked: a retry, the stuck line, a poll. */
export function nextWakeAt(rec: UpdateRecord, now: number, lastCheckAt: number): number {
  const candidates = [lastCheckAt + CHECK_INTERVAL_MS];
  if (rec.nextRetryAt !== undefined) candidates.push(rec.nextRetryAt);
  if (rec.since !== undefined && !isStuck(rec, now))
    candidates.push(rec.since + UPDATE_STUCK_AFTER_MS);
  return Math.max(now, Math.min(...candidates));
}
