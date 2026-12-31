// A chat's status, decided by the server alone (spec/12 § Chat status).
//
// Every fact has one owner and the others hold its current value. The host owns
// what happens on the host (the turn running, open questions, a turn owed after a
// limit, a retry, an interruption, a failure) and sends it whole per chat
// (`host.chat_facts`); the server replaces its copy and never adds changes up.
// The server owns what only it knows: the messages it holds for an away host,
// whether the host is away, and its queue. Accounts report their state
// (spec/10 § Account states); whether an owed turn is paused until a reset,
// waiting for sign-in or out of credit is read from the account it ran on.
// Status = derive(host facts + server facts + account state).

import {
  formatResumeTime,
  type AccountState,
  type ChatStatusInfo,
  type ChatStatusState,
  type HostChatFacts,
} from '@patch/wire';

/** A host that is away, as the status names it: how, since when, and what to call it. */
export interface AwayHost {
  kind: 'restarting' | 'offline';
  since: number;
  hostName: string;
}

type WithoutSince<T> = T extends unknown ? Omit<T, 'since'> : never;
export type StatusTarget = WithoutSince<ChatStatusInfo> & { state: ChatStatusState };

/** Turn failures that are a missing sign-in, for a chat whose account the server cannot name. */
const SIGNED_OUT_CODES = new Set(['claude_oauth_missing', 'chatgpt_login_required']);
/** The failure of a chat its host no longer has. */
export const LOST_CHAT = 'chat_not_found';
const SESSION_GONE_CODES = new Set(['claude_session_missing', 'claude_session_invalid']);

/** What the host holds for a chat, as its latest snapshot stated it. */
export type HostFacts = Omit<HostChatFacts, 'chatId'>;

/** A chat the host holds nothing for. */
export const AT_REST: HostFacts = {
  turns: [],
  requests: [],
  pending: 0,
  owed: null,
  retrying: null,
  declaredQuestion: false,
  toolSince: null,
  failed: null,
  accountId: null,
};

/** What the server knows about one chat, from which its status is derived. */
export interface ChatStatusFacts {
  /** The host's own facts, replaced whole by each snapshot. */
  host: HostFacts;
  /** A held message expired undelivered: the words of the failure. */
  heldExpired: string | null;
  /** The host said it does not hold the chat, until it next speaks of it: the words of the failure. */
  lost: string | null;
}

export function emptyFacts(): ChatStatusFacts {
  return { host: AT_REST, heldExpired: null, lost: null };
}

/** The state of an account by id, as the server holds it; undefined for one it does not know. */
export type AccountStateLookup = (accountId: string) => AccountState | undefined;

const noAccounts: AccountStateLookup = () => undefined;

/**
 * The status of a chat whose turn is owed on a limit (spec/12 § Limits and sign-in). Running out of credit is a
 * wait, never a failure: the chat is paused, with the reset when one is known, and the host carries on by itself
 * when an account the chat may use has credit. Only an account that needs a person (signed out, broken) says so.
 */
function limitStatus(
  limit: NonNullable<HostFacts['owed']>,
  account: AccountState | undefined,
): StatusTarget {
  const accountId = limit.accountId;
  const about = accountId !== undefined ? { accountId } : {};
  const paused = (resetsAt: number | undefined): StatusTarget => ({
    state: 'paused',
    reason: limit.scope,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(limit.message !== undefined ? { message: limit.message } : {}),
    ...about,
  });
  switch (account?.state) {
    case 'signed_out':
      return { state: 'waiting_for_sign_in', reason: 'signed_out', ...about };
    case 'broken':
      return { state: 'failed', reason: 'account_broken', message: account.message, ...about };
    case 'limited':
      return paused(account.until ?? limit.resetsAt);
    default:
      return paused(limit.resetsAt);
  }
}

/** Where a chat is in its turn, as the notifiers and the job gate read the server's status. */
export type TurnPhase = 'running' | 'permission' | 'failed' | 'away' | 'idle';

/** The coarse reading of a status: a turn working, held on a permission, failed, its host away, or at rest. */
export function turnPhase(
  status: { state: string; reason?: string } | undefined,
): TurnPhase | undefined {
  if (!status) return undefined;
  switch (status.state) {
    case 'running':
      return 'running';
    case 'waiting_for_user':
      return status.reason === 'permission' ? 'permission' : 'idle';
    case 'failed':
    case 'waiting_for_sign_in':
      return 'failed';
    case 'host_restarting':
    case 'host_offline':
      return 'away';
    default:
      return 'idle';
  }
}

/**
 * Whether a chat has finished the work it was given. Only idle and failed are finished: a chat paused until a
 * reset, waiting on a question, a sign-in or its away host will carry on, so what holds a place for it keeps it.
 * No status at all is unknown, not finished.
 */
export function isFinished(status: { state: string } | undefined): boolean {
  return status?.state === 'idle' || status?.state === 'failed';
}

/** Whether the status says the chat's host no longer has it. */
export function isLost(status: { state: string; reason?: string } | undefined): boolean {
  return status?.state === 'failed' && status.reason === LOST_CHAT;
}

/**
 * A request a person's message settles: the host says so per request
 * (`message`); a host that states none is read by `question` alone.
 */
export function takesMessage(r: ChatStatusFacts['host']['requests'][number]): boolean {
  return r.message !== undefined || (r.kind === undefined && r.question);
}

/** True while a turn is in flight or a permission is open: the host is occupied, whatever the server queues. */
export function hostBusy(facts: ChatStatusFacts): boolean {
  return facts.host.turns.length > 0 || facts.host.requests.some((r) => !takesMessage(r));
}

/** True when the chat has a turn in flight or a request waiting on the user. */
export function isMidTurn(facts: ChatStatusFacts): boolean {
  return facts.host.turns.length > 0 || facts.host.requests.length > 0;
}

/** True when the host accepted work it has not begun; a chat it holds for credit is waiting, not about to start. */
function isAboutToStart(host: HostFacts): boolean {
  return host.pending > 0 && host.owed === null;
}

/** True when the host going away interrupts the chat: mid-turn, or about to start one. */
export function isInterruptible(facts: ChatStatusFacts): boolean {
  return isMidTurn(facts) || isAboutToStart(facts.host);
}

/**
 * The one status the facts give. `owed` is work the server itself holds for
 * the chat (a queued message it is about to release), which keeps a chat
 * running between turns rather than flickering idle.
 */
export function deriveStatus(
  facts: ChatStatusFacts,
  owed = false,
  accounts: AccountStateLookup = noAccounts,
  hostAway: AwayHost | null = null,
): StatusTarget {
  const target = stateOf(facts, owed, accounts, hostAway);
  const end = facts.host.lastEnd;
  const on = target.state === 'waiting_for_user' ? waitingOn(facts.host) : null;
  return {
    ...target,
    ...(end ? { lastEnd: end } : {}),
    ...(on ? on : {}),
  };
}

/**
 * What the turn is parked on, from the requests the host states. An approval
 * outranks the rest (a message does not settle it, so it decides what a message
 * does); then a hand-off, then a question. A host that states no `kind` is read by
 * `question` alone, as before.
 */
export function waitingOn(host: HostFacts): {
  waitingOn: 'permission' | 'question' | 'handoff';
  messageEffect?: 'answers' | 'cancels';
  message?: string;
} | null {
  const kindOf = (r: HostFacts['requests'][number]) =>
    r.kind ?? (r.question ? 'question' : 'permission');
  const rank = { permission: 0, handoff: 1, question: 2 } as const;
  const top = [...host.requests].sort((a, b) => rank[kindOf(a)] - rank[kindOf(b)])[0];
  if (top) {
    const effect = top.message ?? (top.kind === undefined && top.question ? 'answers' : undefined);
    return {
      waitingOn: kindOf(top),
      ...(effect ? { messageEffect: effect } : {}),
      ...(kindOf(top) === 'handoff' && top.label ? { message: top.label } : {}),
    };
  }
  if (host.declaredQuestion) return { waitingOn: 'question', messageEffect: 'answers' };
  return null;
}

/** The turn running now, as a Stop names it. */
const turnOf = (host: HostFacts): { turnId?: string } =>
  host.turns[0] ? { turnId: host.turns[0].turnId } : {};

function stateOf(
  facts: ChatStatusFacts,
  owed: boolean,
  accounts: AccountStateLookup,
  hostAway: AwayHost | null,
): StatusTarget {
  if (hostAway !== null) {
    const away = { away: hostAway.kind, awaySince: hostAway.since, hostName: hostAway.hostName };
    // A message held for the away host is what the user is waiting on: it says
    // so, and so does one that expired undelivered.
    if (facts.heldExpired !== null) {
      return { state: 'failed', reason: 'held_message_expired', message: facts.heldExpired };
    }
    // The host is still away behind the message the queue holds: the chat says so too.
    if (owed) {
      return { state: 'queued_offline', ...away };
    }
    return { state: hostAway.kind === 'restarting' ? 'host_restarting' : 'host_offline', ...away };
  }
  const host = facts.host;
  // A permission asked inside a turn, or still open after it, is `permission`; a
  // question left open once the turn has ended is `question`.
  if (host.requests.length > 0) {
    const permission = host.turns.length > 0 || host.requests.some((r) => !r.question);
    return {
      state: 'waiting_for_user',
      reason: permission ? 'permission' : 'question',
      ...turnOf(host),
    };
  }
  if (host.turns.length > 0) return { state: 'running', ...turnOf(host) };
  if (facts.heldExpired !== null) {
    return { state: 'failed', reason: 'held_message_expired', message: facts.heldExpired };
  }
  if (facts.lost !== null) return { state: 'failed', reason: LOST_CHAT, message: facts.lost };
  if (owed || isAboutToStart(host)) return { state: 'running' };
  if (host.waitingForConnection) return { state: 'paused', reason: 'no_connection' };
  if (host.retrying) {
    const { cause, attempt, of, retryAt, provider, unreachable } = host.retrying;
    const at = retryAt !== undefined ? ` · trying again ${formatResumeTime(retryAt)}` : '';
    const message = unreachable
      ? `Can't reach ${provider ?? 'the provider'}${at}`
      : cause === 'outage'
        ? `Provider erroring${at}`
        : `Error, trying again (attempt ${(attempt ?? 1) + 1}${of !== undefined ? ` of ${of}` : ''})${at}`;
    return { state: 'paused', reason: 'retrying', message };
  }
  if (host.owed) {
    const accountId = host.owed.accountId ?? host.accountId ?? undefined;
    const limit = { ...host.owed, ...(accountId !== undefined ? { accountId } : {}) };
    return {
      ...limitStatus(limit, accountId !== undefined ? accounts(accountId) : undefined),
      limit,
    };
  }
  if (host.declaredQuestion) return { state: 'waiting_for_user', reason: 'question' };
  if (host.failed) {
    const err = host.failed;
    // A failed turn on an account that is signed out or out of credit stops and
    // asks, whatever the failure's own code said (spec/10 § Account states).
    const accountId = host.accountId ?? undefined;
    const account = accountId !== undefined ? accounts(accountId) : undefined;
    if (account?.state === 'signed_out') {
      return {
        state: 'waiting_for_sign_in',
        reason: 'signed_out',
        accountId: accountId!,
        ...(err ? { message: err.message } : {}),
      };
    }
    if (account?.state === 'out') {
      return {
        state: 'failed',
        reason: 'out_of_credit',
        message: account.message,
        accountId: accountId!,
      };
    }
    if (err && SIGNED_OUT_CODES.has(err.code)) {
      // Signed in again since: nothing is owed, so the chat is at rest.
      if (account !== undefined) return { state: 'idle' };
      return { state: 'waiting_for_sign_in', reason: err.code, message: err.message };
    }
    if (err && SESSION_GONE_CODES.has(err.code)) {
      return { state: 'failed', reason: 'session_gone', message: err.message };
    }
    return {
      state: 'failed',
      reason: err?.code ?? 'unknown',
      ...(err ? { message: err.message } : {}),
    };
  }
  return { state: 'idle' };
}

/**
 * A host snapshot for a chat: the host's facts are replaced whole. A turn
 * running clears what the server held for the chat, and the host speaking
 * ends its away mark. A chat the host `named` is one it has.
 */
export function factsOnHostSnapshot(
  prev: ChatStatusFacts,
  host: HostFacts,
  named: boolean,
): ChatStatusFacts {
  const started = host.turns.length > 0;
  return {
    ...prev,
    host,
    ...(started ? { heldExpired: null } : {}),
    ...(named ? { lost: null } : {}),
  };
}

/**
 * Facts read back from disk: only the server's own. The host's are not kept; it
 * states them whole when it attaches.
 */
export function restoredFacts(saved: Partial<ChatStatusFacts>): ChatStatusFacts {
  return { host: AT_REST, heldExpired: saved.heldExpired ?? null, lost: saved.lost ?? null };
}

/** The changes spec/12 § Allowed transitions names. A status may always stay what it is. */
const ALLOWED: Record<ChatStatusState, readonly ChatStatusState[]> = {
  // A question the agent declares as its turn ends can land after the end itself.
  idle: ['running', 'queued_offline', 'waiting_for_user', 'host_restarting', 'host_offline'],
  running: [
    'waiting_for_user',
    'idle',
    'paused',
    'waiting_for_sign_in',
    'failed',
    'host_restarting',
    'host_offline',
  ],
  waiting_for_user: ['running', 'idle', 'host_restarting', 'host_offline'],
  // The host took the message: a turn starts, or (a duplicate, or one steered
  // into a turn that already ended) the chat is as its other facts say; or it
  // refused it. A held message that expires leaves the host away showing.
  queued_offline: [
    'running',
    'idle',
    'failed',
    'waiting_for_user',
    'paused',
    'waiting_for_sign_in',
    'host_restarting',
    'host_offline',
  ],
  // When the host is back its own facts decide again, whatever they are; a
  // message held meanwhile reads queued.
  host_restarting: [
    'host_offline',
    'running',
    'waiting_for_user',
    'idle',
    'paused',
    'waiting_for_sign_in',
    'failed',
    'queued_offline',
  ],
  host_offline: [
    'running',
    'waiting_for_user',
    'idle',
    'paused',
    'waiting_for_sign_in',
    'failed',
    'queued_offline',
  ],
  // The account a paused or stopped chat ran on can change state under it:
  // signed out, out of credit, signed in again, credit back.
  paused: ['running', 'idle', 'waiting_for_sign_in', 'failed', 'host_restarting', 'host_offline'],
  waiting_for_sign_in: ['running', 'idle', 'paused', 'failed', 'host_restarting', 'host_offline'],
  failed: [
    'running',
    'queued_offline',
    'paused',
    'waiting_for_sign_in',
    'host_restarting',
    'host_offline',
  ],
};

export function isAllowedTransition(from: string, to: ChatStatusState): boolean {
  return from === to || (ALLOWED[from as ChatStatusState]?.includes(to) ?? false);
}

/**
 * The next status. `since` moves only when the state changes; the details
 * (reason, reset time) always follow the latest fact.
 */
export function nextStatus(
  prev: ChatStatusInfo | null,
  target: StatusTarget,
  now: number,
): ChatStatusInfo {
  const since = prev && prev.state === target.state ? prev.since : now;
  return { ...target, since };
}
