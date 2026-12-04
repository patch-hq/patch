// What every surface says about a running turn, a waiting message and how a turn
// ended (spec/14 § Running-turn controls, spec/04 § Message queueing). The server
// states all of it (`chatStatus.lastEnd / waitingOn / messageEffect`,
// `chat.queued.delivery`, `chat.queue_refused`); web and phone read it through
// these pure helpers and guess nothing.

import type { ChatStatusInfo, LimitNext, QueueDelivery, TurnEndCause } from './events.js';

type StatusLike = Pick<
  ChatStatusInfo,
  'state' | 'reason' | 'message' | 'lastEnd' | 'waitingOn' | 'messageEffect'
>;

// ---------------------------------------------------------------- queue chips

function ordinal(n: number): string {
  // 11/12/13 take "th" despite ending 1/2/3 — and so do 111/112/113.
  const teen = n % 100;
  if (teen >= 11 && teen <= 13) return `${n}th`;
  const last = n % 10;
  if (last === 1) return `${n}st`;
  if (last === 2) return `${n}nd`;
  if (last === 3) return `${n}rd`;
  return `${n}th`;
}

/** `10:40`, or `17 Dec 10:40` when not today. */
export function formatResumeTime(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (new Date(now).toDateString() === d.toDateString()) return time;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

/** The chat's turn is held on its account: nothing queued behind it runs until that lifts. */
export interface CreditPause {
  /** `limit`: a usage limit, waiting for a reset. `out`: out of credit. `signed_out`: needs signing in. */
  kind: 'limit' | 'out' | 'signed_out';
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
          | { state: string; reason?: string; resetsAt?: number; limit?: { next: LimitNext } }
          | undefined;
      }
    | undefined,
): CreditPause | null {
  const st = row?.chatStatus;
  if (!st) return null;
  // A pause that waits for the user does not resume at any time (spec/10 § Limits).
  const waitsForUser = st.limit?.next === 'switch_provider' || st.limit?.next === 'ask';
  const at = !waitsForUser && st.resetsAt !== undefined && st.resetsAt > 0 ? st.resetsAt : null;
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
  /** `stuck` offers Send now and Remove with the warning look; `held` is quiet. */
  tone: 'normal' | 'held' | 'stuck';
}

const HELD_TEXT = {
  approval: 'Waiting for your approval',
  host_away: 'Waiting for the host to come back',
  memory: 'Waiting: host low on memory',
} as const;

/**
 * The chip on a waiting message: when the server will put it in. `position` is
 * the 1-based place in the queued block as drawn. `delivery` is the server's
 * statement; an older server sends none, and the chip then carries the place alone.
 */
export function queueChip(args: {
  position: number;
  delivery?: QueueDelivery | undefined;
  pause?: CreditPause | null | undefined;
  now?: number;
}): QueueChip {
  const { position, delivery, pause } = args;
  const now = args.now ?? Date.now();
  const place = position > 1 ? `${ordinal(position)} · ` : '';
  if (delivery?.when === 'stuck') {
    const min = Math.max(1, Math.round((now - delivery.since) / 60_000));
    return {
      text: `Not sent yet · waiting ${min} min`,
      title: 'This message has not gone in. It is being sent again; send it now or remove it.',
      tone: 'stuck',
    };
  }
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
            : pause.resetsAt !== null && pause.resetsAt <= now
              ? `The ${limitName(pause.scope)} has reset; this runs once the paused turn resumes`
              : `The ${limitName(pause.scope)} was reached; this runs once it resets`,
      tone: 'held',
    };
  }
  if (delivery?.when === 'tool') {
    return {
      text: position > 1 ? `${place}after this step` : 'Goes in after this step',
      title: 'Goes in when the agent finishes its current tool call',
      tone: 'normal',
    };
  }
  if (delivery?.when === 'turn') {
    return {
      text: position > 1 ? `${place}after this turn` : 'Runs after this turn',
      title: 'Runs as its own turn once the current one ends',
      tone: 'normal',
    };
  }
  // Older server: no delivery statement, so only the place is known.
  return {
    text: position > 1 ? `${ordinal(position)} in queue` : 'Queued',
    title: 'Waiting to be sent',
    tone: 'normal',
  };
}

export const QUEUE_PROMOTE_LABEL = 'Send now';
export const QUEUE_REMOVE_LABEL = 'Remove';

/** The error toast for a queue control the server refused. */
export function queueRefusedText(
  action: 'unqueue' | 'promote' | 'edit',
  reason: 'delivered' | 'unknown',
): string {
  if (reason === 'unknown') return "That message isn't in the queue any more.";
  switch (action) {
    case 'unqueue':
      return "That message has already gone in, so it can't be removed.";
    case 'promote':
      return "That message has already gone in, so it can't be sent now.";
    case 'edit':
      return "That message has already gone in, so it can't be edited. Your edit is in the composer.";
  }
}

// ------------------------------------------------------------- how a turn ended

/**
 * The line under a turn that ended by a person's act, or null: a completed turn
 * needs none, a failure draws its own error, and a cut-off (the machine going
 * down) keeps the host's own record line with its Continue.
 */
export function turnEndLine(cause: TurnEndCause | undefined): string | null {
  if (cause === 'stopped') return 'You stopped this.';
  if (cause === 'interrupted') return 'Interrupted by your next message.';
  return null;
}

/** Whether Continue belongs on the line for `cause`: a stop can be carried on; an interruption already was. */
export function turnEndOffersContinue(cause: TurnEndCause | undefined): boolean {
  return cause === 'stopped';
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
    return 'Send and end hand-off';
  }
  return null;
}

/**
 * The goal is on hold because the person stopped the chat: the last turn ended
 * `stopped` and none has run since. `legacyPausedByStop` is the goal's own flag,
 * read ONLY for a host too old to state `lastEnd` (compat, not a fallback).
 */
export function goalPausedByStop(
  status: Pick<StatusLike, 'state' | 'lastEnd'> | null | undefined,
  legacyPausedByStop?: boolean,
): boolean {
  if (status?.lastEnd) return status.lastEnd.cause === 'stopped' && status.state !== 'running';
  return legacyPausedByStop === true;
}

export const GOAL_PAUSED_BY_STOP_TEXT = 'Paused because you stopped the chat';
