import type { AttachmentRef, ChatInputEvent, DecisionAnswer, McpAppRef } from '@patch/wire';

/** How long a change the phone still owns waits to reach the server before it is shown as not sent. */
export const HOLD_MS = 60 * 60 * 1000;
export const NOT_SENT_IN_AN_HOUR = 'Not sent within an hour';
export const NOT_CONFIRMED_IN_AN_HOUR = 'Not confirmed within an hour';

export interface OutboxFile {
  /** Names the file within its turn; also the id it has on a draft it was attached to. */
  key: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'file';
  /** Where this surface holds the bytes (a file uri on mobile, a blob key on web). */
  source?: string;
  /** A served url, for a file another surface attached and this one never had. */
  url?: string;
  width?: number;
  height?: number;
  /** Set once the file is on the server. */
  ref?: AttachmentRef;
}

export interface OutboxTurn {
  chatId: string;
  text: string;
  files: OutboxFile[];
  /** The Tools panel's OFF set, when the person has changed it here; otherwise empty. */
  disabledTools: string[];
  /** The person changed the OFF set here, so an empty one is sent too: it turns every tool back on. */
  toolsChanged?: true;
  /** Folds the turn into the bubble with this original seq. */
  retryOfSeq?: number;
  /** Host holds the turn until the running one ends. */
  afterTurn?: boolean;
  /** The MCP app that asked for this message; absent for what the person typed. */
  fromApp?: McpAppRef;
  /** The decision card this message answers; its text is the note, or on a `text` card the answer. */
  answers?: DecisionAnswer;
  /** A restricted run wrote these words (`NotifyActions.restrictedReplies`), so what they start is restricted. */
  restricted?: true;
  /** Heard by an open microphone and sent with no press: a screen's one-way call. */
  spoken?: true;
  /** Once sent, ask the host to run this turn now instead of after the running one. */
  interrupt?: boolean;
  /** The new-chat draft the files were attached to; they move to the chat first. */
  draftId?: string;
  /** Not sent until `release`: a pre-send check is running. */
  held?: boolean;
  /** The chat's folder, for a surface that has no row for the chat yet. */
  folder?: string;
}

interface Queued {
  localId: string;
  /** Orders the lane, and starts the hour (unless sent again): `Date.now() * 1000` plus a counter. */
  at: number;
  /** When it was last given to the link, and not taken back since: the server may have it, unconfirmed. */
  handedAt?: number;
  /** When the user sent it again: the hour counts from here instead of from `at`. */
  sentAgainAt?: number;
  /** Terminal until the user sends it again or discards it; `message` is what to show. */
  failure?: {
    stage: 'upload' | 'send' | 'blocked';
    message: string;
    detail?: string;
    /** The chat refused this turn: a restart does not send it again. */
    refused?: true;
  };
}

/** A chat turn, sent over the socket and removed when the host acknowledges it. */
export interface OutboxEntry extends OutboxTurn, Queued {
  kind: 'turn';
  promoted: boolean;
}

/** Any other change a person made: an absolute value, sent as one request. A repeat of it is harmless. */
export interface ChangeEntry extends Queued {
  kind: 'change';
  /** What the change is, for whoever sends it: `chat.pin`, `chat.rename`... */
  name: string;
  /** What it applies to; changes of one lane are sent in order, lanes in parallel. */
  lane: string;
  body: unknown;
  /** Kept in step for the person without being something they did: never counted as waiting or not sent. */
  background?: true;
}

export type QueueEntry = OutboxEntry | ChangeEntry;

export type OutboxChange =
  | { type: 'upsert'; entry: QueueEntry }
  /** The entry just failed; the user has to act. */
  | { type: 'failed'; entry: QueueEntry }
  | { type: 'remove'; lane: string; localId: string; delivered: boolean };

export type OutboxPhase = 'uploading' | 'held' | 'sending' | 'notSent';

export const laneOf = (entry: QueueEntry): string =>
  entry.kind === 'turn' ? entry.chatId : entry.lane;

/** When an entry that has not reached the server stops being sent. The hour is for what a person sent: a background change never stops. */
export const expiresAt = (entry: QueueEntry): number =>
  entry.kind === 'change' && entry.background
    ? Infinity
    : (entry.sentAgainAt ?? Math.floor(entry.at / 1000)) + HOLD_MS;

/** Past its hour without the server's answer: it is not sent again, whatever has happened to it since. */
export const isExpired = (entry: QueueEntry, now: number): boolean => now >= expiresAt(entry);

/** Every file is served under the turn's chat: uploaded, and moved off its new-chat draft. */
export const filesOnChat = (entry: OutboxEntry): boolean =>
  entry.promoted && entry.files.every((f) => f.ref);

export function phaseOf(entry: QueueEntry, now = Date.now()): OutboxPhase {
  if (entry.failure || isExpired(entry, now)) return 'notSent';
  if (entry.kind === 'change') return 'sending';
  if (!filesOnChat(entry)) return 'uploading';
  return entry.held ? 'held' : 'sending';
}

/** What the server said, kept for a Details line; never the reason itself. */
export function notSentDetail(entry: QueueEntry): string | null {
  return entry.failure?.detail ?? null;
}

/** A port rejects with this when the other end refused the change: `message` is the sentence to show, `detail` the raw cause. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'Refused';
  }
}

/** A port rejects with this when the change was not refused, only could not be taken now: it is held and sent when the link or its host next changes. */
export class TryLater extends Error {
  constructor(message = 'try later') {
    super(message);
    this.name = 'TryLater';
  }
}

/** The reason to show beside a not-sent entry; a failure past the hour keeps the refusal's own words. */
export function notSentReason(entry: QueueEntry, now = Date.now()): string | null {
  if (entry.failure) return entry.failure.message;
  if (!isExpired(entry, now)) return null;
  return entry.handedAt === undefined ? NOT_SENT_IN_AN_HOUR : NOT_CONFIRMED_IN_AN_HOUR;
}

/** The line under a message that was not sent for `reason`. */
export const notSentLine = (reason: string): string => `Not sent: ${reason}`;

/** The whole line under an entry that is not sent: a refusal says why; an hour that ran out says only that, as it was not sent or not confirmed. */
export function notSentText(entry: QueueEntry, now = Date.now()): string | null {
  const reason = notSentReason(entry, now);
  if (reason === null) return null;
  return reason === NOT_CONFIRMED_IN_AN_HOUR || reason === NOT_SENT_IN_AN_HOUR
    ? reason
    : notSentLine(reason);
}

export interface QueueStats {
  /** Entries held because they cannot go now. */
  waiting: number;
  notSent: number;
  /** When the next unsent entry reaches its hour, for one re-render at that moment; null with none. */
  nextExpiry: number | null;
}

/**
 * Counted by what the person did: a new chat is one action, though it holds a spawn and its first turn,
 * so a turn in a lane that still holds the spawn adds nothing of its own.
 */
export function statsOf(
  entries: Iterable<QueueEntry>,
  now: number,
  isHeld: (entry: QueueEntry) => boolean,
): QueueStats {
  const stats: QueueStats = { waiting: 0, notSent: 0, nextExpiry: null };
  const all = [...entries];
  const spawning = new Set(
    all.flatMap((e) => (e.kind === 'change' && e.name === 'chat.spawn' ? [e.lane] : [])),
  );
  for (const entry of all) {
    if (entry.kind === 'turn' && spawning.has(entry.chatId)) continue;
    if (entry.kind === 'change' && entry.background) continue;
    if (phaseOf(entry, now) === 'notSent') {
      stats.notSent += 1;
      continue;
    }
    if (isHeld(entry)) stats.waiting += 1;
    const at = expiresAt(entry);
    stats.nextExpiry = stats.nextExpiry === null ? at : Math.min(stats.nextExpiry, at);
  }
  return stats;
}

export function chatInputEvent(entry: OutboxEntry): ChatInputEvent {
  const attachments = entry.files.flatMap((f) => (f.ref ? [f.ref] : []));
  return {
    type: 'chat.input',
    chatId: entry.chatId,
    message: entry.text,
    localId: entry.localId,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(entry.toolsChanged || entry.disabledTools.length > 0
      ? { disabledTools: entry.disabledTools }
      : {}),
    ...(entry.retryOfSeq !== undefined ? { retryOfSeq: entry.retryOfSeq } : {}),
    ...(entry.afterTurn ? { afterTurn: true } : {}),
    ...(entry.fromApp ? { fromApp: entry.fromApp } : {}),
    ...(entry.answers ? { answers: entry.answers } : {}),
    ...(entry.restricted ? { restricted: true as const } : {}),
    ...(entry.spoken ? { spoken: true as const } : {}),
  };
}
