import type { SystemContextItem, WireEvent } from '@patch/wire';
import { headCodePoints, isTransientChatError } from '@patch/wire';
import { formatReset } from '../../lib/usage.js';
import { statusOf } from '../types.js';
import { appendOnce, bump, ensureRow, insertLive, ledgerAdd, ownTimeline } from './draft.js';
import type { Draft, Handlers } from './draft.js';
import type { ChatEventEntry } from './types.js';

type ChatMessage = Extract<WireEvent, { type: 'chat.message' }>;
type ChatError = Extract<WireEvent, { type: 'chat.error' }>;

/** A turn's move to another account, with when the spent one comes back. */
export function accountSwitchLine(sw: { from: string; to: string; until?: number }): string {
  const back = sw.until !== undefined ? ` until ${formatReset(sw.until)}` : ' of credit';
  return `Switched from ${sw.from} to ${sw.to} — ${sw.from} is out${back}`;
}

const isUserTurnStart = (e: ChatEventEntry): boolean =>
  e.kind === 'message' && e.role === 'user' && e.midTurn !== true && e.queued !== true;

/** Tool calls made since the turn began, not counting the entry at `ignoreIndex`. */
function stepsInCurrentTurn(list: readonly ChatEventEntry[], ignoreIndex: number): number {
  let steps = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (i === ignoreIndex) continue;
    if (isUserTurnStart(list[i]!)) break;
    if (list[i]!.kind === 'tool_call') steps++;
  }
  return steps;
}

/** The host tags spoken turns `[voice • …]` and a hand-off's request `[voice hand-off • …]`. */
const stripVoicePrefix = (s: string): string =>
  s.replace(/^\[voice(?: hand-off)? • [^\]]+\]\s*/, '');
const isSpokenInCall = (s: string): boolean => /^\[voice • [^\]]+\]/.test(s);
const isVoiceHandoff = (s: string): boolean => /^\[voice hand-off • [^\]]+\]/.test(s);

/** Transcript furniture: entries identified by (seq, kind), never streamed or reconciled. */
function furniture(d: Draft, e: ChatMessage): ChatEventEntry | null {
  const base = { seq: e.seq, content: e.content, at: d.now };
  if (e.error) return { ...base, kind: 'error' };
  if (e.permissionModeChange !== undefined) {
    return {
      ...base,
      kind: 'permission_mode',
      permissionMode: e.permissionModeChange,
      ...(e.permissionModeChangeAutomatic ? { permissionModeChangeAutomatic: true } : {}),
    };
  }
  if (e.role === 'system') {
    if (e.sessionGone === true) return { ...base, kind: 'session_gone' };
    if (e.handoffLink) return { ...base, kind: 'handoff_link', linkedChatId: e.handoffLink.chatId };
    if (e.sessionChange?.handoff !== undefined) return { ...base, kind: 'handoff' };
  }
  if (e.compaction) return { ...base, kind: 'compaction', compaction: e.compaction };
  return null;
}

/** The entry fields a message event states, as written on a new entry or folded onto a held one. */
function messageFields(e: ChatMessage, spoken: boolean): Partial<ChatEventEntry> {
  const fields: Record<string, unknown> = {
    attachments: e.attachments?.length ? e.attachments : undefined,
    messageAt: e.createdAt,
    systemContext: e.systemContext?.length ? e.systemContext : undefined,
    jobTrigger: e.jobTrigger,
    origin: e.origin === 'machine' ? 'machine' : undefined,
    hookTrigger: e.hookTrigger,
    goalTrigger: e.goalTrigger,
    synthetic: e.synthetic,
    hostOffline: e.hostOffline,
    recovery: e.recovery,
    accountSwitch: e.accountSwitch ? true : undefined,
    branchSendBack: e.branchSendBack,
    voiceHandoff: e.role === 'user' && isVoiceHandoff(e.content),
    voice: spoken,
  };
  const out = Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined && v !== false),
  ) as Partial<ChatEventEntry>;
  // A correction may clear what was unspoken, so keep the key even when undefined.
  return spoken ? { ...out, unspoken: e.unspoken } : out;
}

/**
 * The entry a persisted message completes, if any: the streaming reply it
 * finishes, the same message re-delivered (a transcript can arrive twice), or
 * the sender's optimistic copy (by localId, else by text, else the voice
 * note's "Transcribing…" placeholder).
 */
function findHeld(
  list: readonly ChatEventEntry[],
  e: ChatMessage,
  content: string,
  spoken: boolean,
): number {
  if (e.role === 'assistant') {
    const s = list.findIndex((x) => x.kind === 'message' && x.role === 'assistant' && x.streaming);
    if (s >= 0 && e.seq >= list[s]!.seq) return s;
  }
  const same = list.findIndex(
    (x) =>
      x.kind === 'message' &&
      x.seq === e.seq &&
      x.role === e.role &&
      (e.role === 'assistant' || spoken || x.content === content) &&
      x.localId === undefined &&
      x.streaming !== true,
  );
  if (same >= 0 || e.role !== 'user') return same;
  // An echo naming a localId is never matched by text: that is another turn.
  const mine =
    e.localId !== undefined
      ? (x: ChatEventEntry) => x.localId === e.localId
      : (x: ChatEventEntry) =>
          x.localId !== undefined &&
          x.role === 'user' &&
          x.content === content &&
          x.upload === undefined;
  const echo = list.findIndex((x) => x.kind === 'message' && mine(x));
  return echo >= 0
    ? echo
    : list.findIndex((x) => x.kind === 'message' && x.role === 'user' && x.transcribing === true);
}

/**
 * Fold a host re-send of a turn onto the bubble that turn already has, as
 * another attempt (spec/12): the turn is in flight again, so its failure marks
 * come off. False when the original is gone; the caller then appends normally.
 */
function foldRetryAttempt(d: Draft, e: ChatMessage): boolean {
  const list = d.timelines[e.chatId];
  const retryOf = e.retryOfSeq;
  const at =
    list?.findIndex(
      (x) =>
        x.kind === 'message' &&
        x.role === 'user' &&
        (x.seq === retryOf || (x.attempts?.some((a) => a.seq === retryOf) ?? false)),
    ) ?? -1;
  if (at < 0) return false;
  const anchor = list![at]!;
  const prior = anchor.attempts ?? [{ seq: anchor.seq }];
  if (prior.some((a) => a.seq === e.seq)) return true;
  // The user's own Retry opened a placeholder attempt; this is its echo.
  const open = prior[prior.length - 1]!.pending ? prior.slice(0, -1) : prior;
  // A generic `sdk_error` is marked on the bubble; it belongs to the previous attempt.
  const settled = open.map((a, i) =>
    i !== open.length - 1 ||
    a.error !== undefined ||
    anchor.turnFailed !== true ||
    anchor.turnErrorMessage === undefined
      ? a
      : { ...a, error: anchor.turnErrorMessage, errorCode: 'sdk_error' },
  );
  const context: SystemContextItem[] | undefined = e.systemContext;
  ownTimeline(d, e.chatId)[at] = {
    ...anchor,
    attempts: [...settled, { seq: e.seq }],
    turnFailed: false,
    turnErrorMessage: undefined,
    turnFailedSeq: undefined,
    deliveryPending: false,
    deliveryFailed: false,
    ...(context?.length ? { systemContext: [...(anchor.systemContext ?? []), ...context] } : {}),
  };
  return true;
}

function reduceMessage(d: Draft, e: ChatMessage): void {
  const id = e.chatId;
  const prev = ensureRow(d, id);
  const content =
    e.role === 'user' || e.role === 'assistant' ? stripVoicePrefix(e.content) : e.content;
  bump(d, id, e.seq, {
    // Only a real agent message makes a chat unread.
    ...(e.role === 'assistant' && !e.error && e.content.trim() !== ''
      ? { lastMessageSeq: Math.max(prev.lastMessageSeq ?? -1, e.seq) }
      : {}),
    // The preview is the first user message, seeded once.
    ...(e.role === 'user' && prev.preview == null ? { preview: headCodePoints(content, 140) } : {}),
    // A user turn ends any call before it; a cancelled call never gets a result.
    ...(e.role === 'user' && e.retryOfSeq === undefined ? { openCallIds: [] } : {}),
  });

  const entry = furniture(d, e);
  if (entry) {
    appendOnce(d, id, entry);
    return;
  }
  if (e.role === 'user' && e.retryOfSeq !== undefined && foldRetryAttempt(d, e)) return;

  const spoken = isSpokenInCall(e.content);
  const held = d.timelines[id] ?? [];
  const at = findHeld(held, e, content, spoken);
  const fields = messageFields(e, spoken);
  const mid = e.midTurn ? { midTurn: true, midTurnStep: stepsInCurrentTurn(held, at) } : {};
  if (at < 0) {
    insertLive(ownTimeline(d, id), {
      seq: e.seq,
      kind: 'message',
      role: e.role,
      content: e.accountSwitch ? accountSwitchLine(e.accountSwitch) : content,
      ...mid,
      ...fields,
      at: d.now,
    });
    return;
  }
  const target = held[at]!;
  if (target.localId !== undefined) ledgerAdd(d, 'settled', `${id}::${target.localId}`);
  const sent = target.localId !== undefined || target.transcribing === true;
  ownTimeline(d, id)[at] = {
    ...target,
    content,
    seq: e.seq,
    ...(target.streaming ? { streaming: false } : {}),
    // The persisted copy confirms delivery and means the turn has left the queue.
    ...(sent
      ? {
          localId: undefined,
          transcribing: false,
          deliveryPending: false,
          deliveryFailed: false,
          queued: false,
        }
      : {}),
    ...mid,
    ...fields,
  };
}

function reduceDelta(d: Draft, e: Extract<WireEvent, { type: 'chat.message_delta' }>): void {
  bump(d, e.chatId, e.messageSeq);
  const list = ownTimeline(d, e.chatId);
  // Matched by the `streaming` flag, not seq: replayed seqs can collide with `messageSeq`.
  const at = list.findIndex((x) => x.kind === 'message' && x.role === 'assistant' && x.streaming);
  if (at >= 0) {
    list[at] = {
      ...list[at]!,
      content: (list[at]!.content ?? '') + e.delta,
      seq: e.messageSeq,
      streaming: true,
    };
    return;
  }
  insertLive(list, {
    seq: e.messageSeq,
    kind: 'message',
    role: 'assistant',
    content: e.delta,
    streaming: true,
    at: d.now,
  });
}

/** Mark an unclassified agent failure on the message that failed (tap to retry, spec/12). */
function markFailedTurn(d: Draft, e: ChatError): boolean {
  const list = d.timelines[e.chatId] ?? [];
  if (list.some((x) => x.kind === 'message' && x.turnFailedSeq === e.seq)) return true;
  const named = (x: ChatEventEntry): boolean =>
    x.kind === 'message' &&
    (x.seq === e.causeSeq || (x.attempts?.some((a) => a.seq === e.causeSeq) ?? false));
  let at = e.causeSeq !== undefined ? list.findIndex(named) : -1;
  // A host without `causeSeq`: the failed turn is the newest user message not already failed.
  for (let i = list.length - 1; at < 0 && i >= 0; i--) {
    if (list[i]!.kind === 'message' && list[i]!.role === 'user' && !list[i]!.turnFailed) at = i;
  }
  if (at < 0) return false;
  ownTimeline(d, e.chatId)[at] = {
    ...list[at]!,
    turnFailed: true,
    turnErrorMessage: e.error.message,
    turnFailedSeq: e.seq,
  };
  return true;
}

function reduceError(d: Draft, e: ChatError): void {
  const row = bump(d, e.chatId, e.seq);
  // A host-link error can trail a state frame proving the chat recovered.
  if (
    isTransientChatError(e.error.code) &&
    ['running', 'waiting_for_user'].includes(statusOf(row) ?? '')
  )
    return;
  if (e.error.code === 'sdk_error' && markFailedTurn(d, e)) return;
  // Out-of-band errors share a sentinel seq, so identity is (seq, code, message).
  appendOnce(
    d,
    e.chatId,
    { seq: e.seq, kind: 'error', errorCode: e.error.code, content: e.error.message, at: d.now },
    'seq',
    'errorCode',
    'content',
  );
}

export const messageHandlers: Handlers = {
  'chat.message_delta': reduceDelta,
  'chat.message': reduceMessage,
  'chat.error': reduceError,
};
