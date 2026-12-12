// What every surface says about a running turn, a waiting message and how a turn
// ended (spec/14 § Running-turn controls, spec/04 § Message queueing). The server
// states all of it (`chatStatus.lastEnd / waitingOn / messageEffect`,
// `chat.queued.delivery`, `chat.queue_refused`); web and phone read it through
// these pure helpers and guess nothing.

import { errorCopy, type ErrorTitle } from './error-copy.js';
import type {
  ChatStatusInfo,
  LimitNext,
  QueueDelivery,
  StoppedBy,
  TurnEndCause,
} from './events.js';

type StatusLike = Pick<
  ChatStatusInfo,
  'state' | 'reason' | 'message' | 'lastEnd' | 'waitingOn' | 'messageEffect'
>;

// ---------------------------------------------------------------- queue chips

/** `10:40`, or `17 Dec 10:40` when not today. */
export function formatResumeTime(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

/** The chat's turn is held on its account: nothing queued behind it runs until that lifts. */
export interface CreditPause {
  /** `limit`: a usage limit, waiting for a reset. `out`: out of credit. `signed_out`: needs signing in. `connection`: the provider cannot be reached. */
  kind: 'limit' | 'out' | 'signed_out' | 'connection' | 'retrying';
  /** For `retrying`: why, in words ("Provider overloaded · trying again 10:40"). */
  detail?: string;
  /** Which pool: `session`, `week`, or another reason the server gave. Only for `limit`. */
  scope?: string;
  /** When the limit lifts, ms-epoch; null when nothing stated one or nothing resumes on its own. */
  resetsAt: number | null;
}

/** The pause a chat row is in, from its server status, or null. */
export function creditPause(
  row:
    | {
        chatStatus?:
          | {
              state: string;
              reason?: string;
              message?: string;
              resetsAt?: number;
              limit?: { next: LimitNext };
            }
          | undefined;
      }
    | undefined,
): CreditPause | null {
  const st = row?.chatStatus;
  if (!st) return null;
  // A pause that waits for the user does not resume at any time (spec/10 § Limits).
  const waitsForUser = st.limit?.next === 'switch_provider' || st.limit?.next === 'ask';
  const at = !waitsForUser && st.resetsAt !== undefined && st.resetsAt > 0 ? st.resetsAt : null;
  if (st.state === 'paused' && st.reason === 'no_connection') {
    return { kind: 'connection', resetsAt: null };
  }
  if (st.state === 'paused' && st.reason === 'retrying') {
    return { kind: 'retrying', resetsAt: null, ...(st.message ? { detail: st.message } : {}) };
  }
  if (st.state === 'paused') {
    return { kind: 'limit', ...(st.reason ? { scope: st.reason } : {}), resetsAt: at };
  }
  if (st.state === 'waiting_for_sign_in') return { kind: 'signed_out', resetsAt: null };
  if (st.state === 'failed' && st.reason === 'out_of_credit')
    return { kind: 'out', resetsAt: null };
  if (st.state === 'failed' && (st.reason === 'limit_no_reset' || st.reason === 'limited')) {
    return { kind: 'limit', resetsAt: at };
  }
  return null;
}

function limitName(scope: string | undefined): string {
  if (scope === 'session') return 'session limit';
  if (scope === 'week') return 'weekly limit';
  return 'usage limit';
}

/** What a pause is, in a few words: "session limit · resumes 20:30". */
export function creditPauseText(pause: CreditPause, now: number = Date.now()): string {
  if (pause.kind === 'out') return 'out of credit';
  if (pause.kind === 'signed_out') return 'signed out';
  if (pause.kind === 'connection') return 'no connection';
  if (pause.kind === 'retrying') return pause.detail ?? 'trying again';
  const name = limitName(pause.scope);
  if (pause.resetsAt === null) return name;
  return pause.resetsAt > now
    ? `${name} · resumes ${formatResumeTime(pause.resetsAt, now)}`
    : `${name} · resuming…`;
}

export interface QueueChip {
  text: string;
  /** Hover / screen-reader detail. */
  title: string;
  /** `held` is quiet. */
  tone: 'normal' | 'held';
}

const HELD_TEXT = {
  approval: 'Waiting for your approval',
  host_away: 'Waiting for the host to come back',
  memory: 'Waiting: host low on memory',
} as const;

/**
 * The chip on a waiting message: when the server will put it in. `position` is
 * the 1-based place in the queued block as drawn (order is shown by position, not
 * words). `delivery` is the server's statement; a message that is simply waiting is `Queued`.
 */
export function queueChip(args: {
  position: number;
  delivery?: QueueDelivery | undefined;
  pause?: CreditPause | null | undefined;
  now?: number;
}): QueueChip {
  const { delivery, pause } = args;
  const now = args.now ?? Date.now();
  // `delivery.when: 'stuck'` is the server's own business: it sends the message again
  // itself, and only a re-send that fails is said (an error toast). The chip reads as
  // any other waiting message.
  if (delivery?.when === 'held') {
    const text = HELD_TEXT[delivery.reason ?? 'host_away'];
    return { text, title: text, tone: 'held' };
  }
  if (pause) {
    return {
      text: `Paused · ${creditPauseText(pause, now)}`,
      title:
        pause.kind === 'out'
          ? 'The account is out of credit; this runs once credit is added and the turn is continued'
          : pause.kind === 'signed_out'
            ? 'The account needs signing in again; this runs after that'
            : pause.kind === 'connection'
              ? 'The provider cannot be reached from the host; this runs once it can'
              : pause.kind === 'retrying'
                ? 'The turn is waiting to be tried again; this runs once it goes through'
                : pause.resetsAt !== null && pause.resetsAt <= now
                  ? `The ${limitName(pause.scope)} has reset; this runs once the paused turn resumes`
                  : `The ${limitName(pause.scope)} was reached; this runs once it resets`,
      tone: 'held',
    };
  }
  if (delivery?.when === 'tool') {
    return {
      text: 'Queued',
      title: 'Goes in when the agent finishes its current tool call',
      tone: 'normal',
    };
  }
  if (delivery?.when === 'turn') {
    return {
      text: 'Queued',
      title: 'Runs as its own turn once the current one ends',
      tone: 'normal',
    };
  }
  // Older server: no delivery statement, so only the place is known.
  return {
    text: 'Queued',
    title: 'Waiting to be sent',
    tone: 'normal',
  };
}

export const QUEUE_PROMOTE_LABEL = 'Send now';
export const QUEUE_EDIT_LABEL = 'Edit';
export const QUEUE_REMOVE_LABEL = 'Remove';

/** The error toast for a queue control the server refused: a title and one detail line. */
export function queueRefusedCopy(
  action: 'unqueue' | 'promote' | 'edit',
  reason: 'delivered' | 'unknown',
): { title: ErrorTitle; detail: string } {
  const why =
    reason === 'unknown'
      ? "It isn't in the queue any more"
      : `It has already gone in, so it can't be ${
          action === 'unqueue' ? 'removed' : action === 'promote' ? 'sent now' : 'edited'
        }`;
  return {
    title: errorCopy.title('queueRefused'),
    detail: action === 'edit' ? `${why}. Your edit is in the composer.` : `${why}.`,
  };
}

// ------------------------------------------------------------- how a turn ended

/** How a turn ended, as an end travels: the cause and, on a stop, who stopped it. */
export interface TurnEndLike {
  cause?: TurnEndCause | undefined;
  stoppedBy?: StoppedBy | undefined;
}

/**
 * Whether the end is a stop the user pressed. A `stopped` end with no `stoppedBy`
 * comes from an older host, which only the user could state (compat).
 */
export function endedByUserStop(end: TurnEndLike | null | undefined): boolean {
  return end?.cause === 'stopped' && end.stoppedBy !== 'other';
}

/**
 * The line under a turn the user ended with the Stop button, or null. Nothing
 * else says anything: a completed turn needs none, a failure draws its own
 * error, a cut-off (the machine going down) keeps the host's own record line
 * with its Continue, and an `interrupted` turn or a stop by something other
 * than the user (an agent, the CLI, an archive) stays where it stopped with no label.
 */
export function turnEndLine(end: TurnEndLike | null | undefined): string | null {
  return endedByUserStop(end) ? 'Stopped' : null;
}

/** Whether Continue belongs on the line for `end`: only a stop the user pressed. */
export function turnEndOffersContinue(end: TurnEndLike | null | undefined): boolean {
  return endedByUserStop(end);
}

// ------------------------------------------------------------------- controls

/**
 * Whether Stop is offered: a live turn, or a turn parked on something a stop
 * releases (an approval, a hand-off). A question only the person can answer is
 * not stopped. An older host states no `waitingOn`; its `reason` reads as before.
 */
export function stopOffered(
  status: Pick<StatusLike, 'state' | 'reason' | 'waitingOn'> | null | undefined,
): boolean {
  if (!status) return false;
  if (status.state === 'running') return true;
  if (status.state !== 'waiting_for_user') return false;
  const on = status.waitingOn ?? (status.reason === 'question' ? 'question' : 'permission');
  return on !== 'question';
}

/** What the header pill says for a chat parked on the person, or null. */
export function headerPill(
  status: Pick<StatusLike, 'state' | 'reason' | 'message' | 'waitingOn'> | null | undefined,
): { text: string } | null {
  if (status?.state !== 'waiting_for_user') return null;
  if (status.waitingOn === 'handoff') {
    const why = status.message?.trim();
    return { text: why ? `Needs you: ${why}` : 'Needs you' };
  }
  if (status.waitingOn === 'question' || status.reason === 'question') {
    return { text: 'Needs your answer' };
  }
  return { text: 'Needs your approval' };
}

/** The send button's label while the turn is parked on a hand-off a message cancels and a message is typed. */
export function sendLabel(
  status: Pick<StatusLike, 'state' | 'waitingOn' | 'messageEffect'> | null | undefined,
  hasText: boolean,
): string | null {
  if (!hasText) return null;
  if (status?.state === 'waiting_for_user' && status.messageEffect === 'cancels') {
    return 'Send and end sign-in';
  }
  return null;
}

/**
 * The goal is on hold because the person stopped the chat: the last turn ended
 * in the user's stop and none has run since. `legacyPausedByStop` is the goal's own flag,
 * read ONLY for a host too old to state `lastEnd` (compat, not a fallback).
 */
export function goalPausedByStop(
  status: Pick<StatusLike, 'state' | 'lastEnd'> | null | undefined,
  legacyPausedByStop?: boolean,
): boolean {
  if (status?.lastEnd) return endedByUserStop(status.lastEnd) && status.state !== 'running';
  return legacyPausedByStop === true;
}

export const GOAL_PAUSED_BY_STOP_TEXT = 'Paused because you stopped the chat';
