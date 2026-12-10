import { isHostAway } from '../chat-status-label.js';
import { isTransientChatError, OUT_OF_BAND_SEQ, type WireEvent } from '../events.js';
import { isTurnStart, type Entry } from './entry.js';
import {
  get,
  insert,
  know,
  afterLast,
  mint,
  noteTurnEnd,
  park,
  promote,
  remove,
  replace,
  turnStartBefore,
  upperBound,
  type Work,
} from './work.js';

type Of<T extends WireEvent['type']> = Extract<WireEvent, { type: T }>;

const ASK_USER_QUESTION = 'AskUserQuestion';

/** The host tags spoken turns `[voice • …]` and a hand-off's request `[voice hand-off • …]`. */
export const stripVoicePrefix = (s: string): string =>
  s.replace(/^\[voice(?:\s+hand-off)?\s*[•·]\s*[^\]]+\]\s*/, '');
const isSpokenInCall = (s: string): boolean => /^\[voice\s*[•·]\s*[^\]]+\]/.test(s);
const isVoiceHandoff = (s: string): boolean => /^\[voice\s+hand-off\s*[•·]\s*[^\]]+\]/.test(s);

/** Drop the keys whose value is undefined or false, so an entry states only what is so. */
function stated<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, v]) => v !== undefined && v !== false),
  ) as Partial<T>;
}

/** An entry that is the latest of its kind at its seq (a replay re-delivers events). */
function appendOnce(w: Work, entry: Entry): boolean {
  if (get(w, entry.key)) return false;
  insert(w, entry);
  return true;
}

const lastIndexWhere = (list: readonly Entry[], pred: (e: Entry) => boolean): number => {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i]!)) return i;
  return -1;
};

// ----------------------------------------------------------------- messages

/** Transcript furniture: entries identified by (kind, seq), never streamed or reconciled. */
function furniture(e: Of<'chat.message'>): Entry | null {
  const base = { seq: e.seq, rank: e.seq, content: e.content };
  if (e.error) return { ...base, key: `e${e.seq}`, kind: 'error' };
  if (e.permissionModeChange !== undefined) {
    return {
      ...base,
      key: `pm${e.seq}`,
      kind: 'permission_mode',
      permissionMode: e.permissionModeChange,
      ...(e.permissionModeChangeAutomatic ? { permissionModeChangeAutomatic: true } : {}),
    };
  }
  if (e.role === 'system') {
    if (e.sessionGone === true) return { ...base, key: `sg${e.seq}`, kind: 'session_gone' };
    if (e.handoffLink) {
      return {
        ...base,
        key: `hl${e.seq}`,
        kind: 'handoff_link',
        linkedChatId: e.handoffLink.chatId,
      };
    }
    if (e.sessionChange?.handoff !== undefined)
      return { ...base, key: `h${e.seq}`, kind: 'handoff' };
  }
  if (e.compaction)
    return { ...base, key: `c${e.seq}`, kind: 'compaction', compaction: e.compaction };
  return null;
}

/** The fields a message event states, as written on a new entry or folded onto a held one. */
function messageFields(e: Of<'chat.message'>, spoken: boolean): Partial<Entry> {
  const out = stated({
    attachments: e.attachments?.length ? e.attachments : undefined,
    messageAt: e.createdAt,
    systemContext: e.systemContext?.length ? e.systemContext : undefined,
    jobTrigger: e.jobTrigger,
    origin: e.origin === 'machine' ? ('machine' as const) : undefined,
    hookTrigger: e.hookTrigger,
    goalTrigger: e.goalTrigger,
    synthetic: e.synthetic,
    hostOffline: e.hostOffline,
    recovery: e.recovery,
    accountSwitch: e.accountSwitch,
    branchSendBack: e.branchSendBack,
    voiceHandoff: e.role === 'user' && isVoiceHandoff(e.content),
    voice: spoken,
  });
  // A correction may clear what was unspoken, so keep the key even when undefined.
  return spoken ? { ...out, unspoken: e.unspoken } : out;
}

/** Tool calls made since the turn began, not counting `entry`. */
function stepsInCurrentTurn(w: Work, entry: Entry | undefined): number {
  let steps = 0;
  for (let i = w.live.length - 1; i >= 0; i--) {
    const e = w.live[i]!;
    if (e === entry) continue;
    if (isTurnStart(e)) break;
    if (e.kind === 'tool_call') steps++;
  }
  return steps;
}

/** The attempt a reply at `seq` belongs to: the last begun by then. */
const ownerOf = (attempts: readonly { seq: number }[], seq: number): number => {
  let owner = 0;
  for (let k = 0; k < attempts.length; k++) if (attempts[k]!.seq <= seq) owner = k;
  return owner;
};

/**
 * The attempt of a re-sent turn that a reply at `seq` belongs to: the last one
 * begun by then. Absent when the turn ran once.
 */
function attemptAt(w: Work, seq: number): number | undefined {
  const open = w.held.openTurn === null ? undefined : get(w, w.held.openTurn);
  const anchor = open && seq >= open.rank ? open : turnStartBefore(w, upperBound(w.live, seq));
  const attempts = anchor?.attempts;
  return anchor && attempts && attempts.length > 1 ? ownerOf(attempts, seq) : undefined;
}

/**
 * Fold a host re-send of a turn onto the bubble that turn already has, as
 * another attempt (spec/12): the turn is in flight again, so its failure marks
 * come off. False when the original is gone; the caller then appends normally.
 */
function foldRetryAttempt(w: Work, e: Of<'chat.message'>): boolean {
  const retryOf = e.retryOfSeq;
  const at = lastIndexWhere(
    w.live,
    (x) =>
      x.kind === 'message' &&
      x.role === 'user' &&
      (x.seq === retryOf || (x.attempts?.some((a) => a.seq === retryOf) ?? false)),
  );
  if (at < 0) return false;
  const anchor = w.live[at]!;
  const held = anchor.attempts ?? [{ seq: anchor.seq }];
  if (held.some((a) => a.seq === e.seq)) return true;
  // The user's own Retry opened a placeholder attempt; this is its echo.
  const prior = held[held.length - 1]!.pending ? held.slice(0, -1) : held;
  // A generic `sdk_error` is marked on the bubble; it belongs to the previous attempt.
  const settled = prior.map((a, i) =>
    i !== prior.length - 1 ||
    a.error !== undefined ||
    anchor.turnFailed !== true ||
    anchor.turnErrorMessage === undefined
      ? a
      : { ...a, error: anchor.turnErrorMessage, errorCode: 'sdk_error' },
  );
  const {
    turnFailed: _f,
    turnErrorMessage: _m,
    turnFailedSeq: _s,
    deliveryPending: _p,
    deliveryFailed: _d,
    ...rest
  } = anchor;
  const context = e.systemContext;
  const attempts = [...settled, { seq: e.seq }];
  replace(w, anchor, {
    ...rest,
    attempts,
    pageable: settled.some((a) => a.error !== undefined) || at < w.live.length - 1,
    ...(context?.length ? { systemContext: [...(anchor.systemContext ?? []), ...context] } : {}),
  });
  // What the turn had already drawn belongs to the attempts before this one.
  for (let i = at + 1; i < w.live.length && !isTurnStart(w.live[i]!); i++) {
    const owner = ownerOf(attempts, w.live[i]!.seq);
    if (w.live[i]!.attempt !== owner) replace(w, w.live[i]!, { ...w.live[i]!, attempt: owner });
  }
  return true;
}

/** The entry a persisted message completes, if any: the streaming reply it finishes, or the same message re-delivered. */
function findHeld(
  w: Work,
  e: Of<'chat.message'>,
  content: string,
  spoken: boolean,
): Entry | undefined {
  if (e.role === 'assistant' && w.held.streaming !== null) {
    const streaming = get(w, w.held.streaming);
    if (streaming && e.seq >= streaming.seq) return streaming;
  }
  const same = (x: Entry): boolean =>
    x.kind === 'message' &&
    x.seq === e.seq &&
    x.role === e.role &&
    (e.role === 'assistant' || spoken || x.content === content) &&
    x.streaming !== true;
  for (let i = w.live.length - 1; i >= 0 && w.live[i]!.rank >= e.seq; i--) {
    if (same(w.live[i]!)) return w.live[i];
  }
  if (e.role !== 'user') return undefined;
  // A send is matched by its localId; an echo that names none (a voice note's) by what was said.
  return e.localId !== undefined
    ? w.tail.find((x) => x.localId === e.localId)
    : w.tail.find(
        (x) =>
          x.role === 'user' &&
          x.upload === undefined &&
          x.localId !== undefined &&
          (x.transcribing === true || x.content === content),
      );
}

function onMessage(w: Work, e: Of<'chat.message'>): void {
  const content =
    e.role === 'user' || e.role === 'assistant' ? stripVoicePrefix(e.content) : e.content;
  const entry = furniture(e);
  if (entry) {
    appendOnce(w, entry);
    return;
  }
  if (e.role === 'user' && e.retryOfSeq !== undefined && foldRetryAttempt(w, e)) return;

  const spoken = isSpokenInCall(e.content);
  const held = findHeld(w, e, content, spoken);
  const fields = messageFields(e, spoken);
  const mid = e.midTurn ? { midTurn: true, midTurnStep: stepsInCurrentTurn(w, held) } : {};
  if (!held) {
    const base = e.role === 'system' ? `s${e.seq}` : `m${e.seq}`;
    const attempt = attemptAt(w, e.seq);
    if (e.localId !== undefined) know(w, e.localId);
    insert(w, {
      key: mint(w, e.localId ?? base),
      seq: e.seq,
      rank: e.seq,
      kind: 'message',
      role: e.role,
      content,
      ...mid,
      ...fields,
      ...(attempt === undefined ? {} : { attempt }),
    });
    return;
  }
  const {
    localId,
    queued: _q,
    delivery: _d,
    queuedOwnTurn: _o,
    streaming: _s,
    deliveryPending: _p,
    deliveryFailed: _f,
    transcribing: _t,
    ...rest
  } = held;
  const next: Entry = { ...rest, content, seq: e.seq, ...mid, ...fields };
  if (w.held.streaming === held.key) w.held.streaming = null;
  if (localId === undefined) return replace(w, held, next);
  // The turn the sender queued is now in the log, under the same key.
  promote(w, held, { ...next, rank: e.seq });
}

function onDelta(w: Work, e: Of<'chat.message_delta'>): void {
  const held = w.held.streaming === null ? undefined : get(w, w.held.streaming);
  if (held) {
    replace(w, held, { ...held, content: (held.content ?? '') + e.delta, seq: e.messageSeq });
    return;
  }
  // A delta that trails its own final message (reordered or replayed frames) is
  // for a reply already finished: opening a new in-flight entry drew it twice.
  // A later user turn means the seq belongs to a new reply (replayed history seqs
  // can collide with a live turn's), so that delta is genuine.
  const done = lastIndexWhere(
    w.live,
    (x) => x.kind === 'message' && x.role === 'assistant' && x.seq === e.messageSeq,
  );
  if (done >= 0 && !w.live.slice(done + 1).some((x) => x.kind === 'message' && x.role === 'user'))
    return;
  const entry: Entry = {
    key: mint(w, `m${e.messageSeq}`),
    seq: e.messageSeq,
    rank: e.messageSeq,
    kind: 'message',
    role: 'assistant',
    content: e.delta,
    streaming: true,
  };
  w.held.streaming = entry.key;
  insert(w, entry);
}

// ------------------------------------------------------------------- errors

/** Mark an unclassified agent failure on the message that failed (tap to retry, spec/12). */
function markFailedTurn(w: Work, e: Of<'chat.error'>): boolean {
  if (lastIndexWhere(w.live, (x) => x.turnFailedSeq === e.seq) >= 0) return true;
  const named = (x: Entry): boolean =>
    x.kind === 'message' &&
    (x.seq === e.causeSeq || (x.attempts?.some((a) => a.seq === e.causeSeq) ?? false));
  let at = e.causeSeq !== undefined ? lastIndexWhere(w.live, named) : -1;
  // A host without `causeSeq`: the failed turn is the newest user message not already failed.
  if (at < 0)
    at = lastIndexWhere(w.live, (x) => x.kind === 'message' && x.role === 'user' && !x.turnFailed);
  if (at < 0) return false;
  const turn = w.live[at]!;
  replace(w, turn, {
    ...turn,
    turnFailed: true,
    turnErrorMessage: e.error.message,
    turnFailedSeq: e.seq,
  });
  return true;
}

function onError(w: Work, e: Of<'chat.error'>): void {
  // A host-link error can trail a state frame proving the chat recovered.
  const state = w.facts.chatStatus?.state;
  if (isTransientChatError(e.error.code) && (state === 'running' || state === 'waiting_for_user')) {
    return;
  }
  if (e.error.code === 'sdk_error' && markFailedTurn(w, e)) return;
  // Out-of-band errors share a sentinel seq, so identity is (seq, code, message).
  const key = `e${e.seq}:${e.error.code}:${e.error.message}`;
  const attempt = attemptAt(w, e.seq);
  appendOnce(w, {
    key,
    seq: e.seq,
    rank: e.seq === OUT_OF_BAND_SEQ ? afterLast(w) : e.seq,
    kind: 'error',
    errorCode: e.error.code,
    content: e.error.message,
    ...(attempt === undefined ? {} : { attempt }),
  });
}

/**
 * The host speaking again resolves the link-lost notice (spec/04 § Activity):
 * drop transient error cards, and `sdk_error` ones once the retry runs. The
 * last one dropped is filed on the failed turn's attempt so the pager keeps it.
 */
function clearTransientErrors(w: Work, retried: boolean): void {
  const removable = (e: Entry): boolean =>
    e.kind === 'error' &&
    (isTransientChatError(e.errorCode) || (retried && e.errorCode === 'sdk_error'));
  const doomed = [...w.held.errors].map((k) => get(w, k)!).filter(removable);
  if (doomed.length === 0) return;
  for (const e of doomed) remove(w, e);
  const last = doomed[doomed.length - 1]!;
  const at = lastIndexWhere(w.live, (e) => e.kind === 'message' && e.role === 'user');
  if (at < 0) return;
  const turn = w.live[at]!;
  const prior = turn.attempts ?? [{ seq: turn.seq }];
  const tail = prior[prior.length - 1]!;
  // An attempt has one outcome; the first recorded is the real one.
  if (tail.error !== undefined) return;
  replace(w, turn, {
    ...turn,
    attempts: [
      ...prior.slice(0, -1),
      {
        ...tail,
        error: last.content,
        ...(last.errorCode !== undefined ? { errorCode: last.errorCode } : {}),
      },
    ],
    pageable: true,
  });
}

/** `running` again: a turn marked failed is back in flight, and its failure becomes its own row. */
function resumeFailedTurn(w: Work): void {
  const at = lastIndexWhere(w.live, (e) => e.kind === 'message' && e.role === 'user');
  const failed = w.live[at];
  if (!failed?.turnFailed) return;
  const { turnFailed: _f, turnErrorMessage: _m, turnFailedSeq: _s, ...rest } = failed;
  replace(w, failed, rest);
  if (failed.turnFailedSeq !== undefined && failed.turnErrorMessage !== undefined) {
    appendOnce(w, {
      key: `e${failed.turnFailedSeq}:sdk_error:${failed.turnErrorMessage}`,
      seq: failed.turnFailedSeq,
      rank: failed.turnFailedSeq,
      kind: 'error',
      errorCode: 'sdk_error',
      content: failed.turnErrorMessage,
    });
  }
}

// -------------------------------------------------------------------- state

function onState(w: Work, e: Of<'chat.state'>): void {
  // `lastUpdated` is host-owned: an older frame is a replay or a race.
  if (e.lastUpdated < w.facts.lastUpdated) return;
  const retried = w.facts.turnRetrying === true;
  const chatStatus = e.chatStatus ?? w.facts.chatStatus;
  w.facts = {
    ...w.facts,
    lastUpdated: e.lastUpdated,
    chatStatus,
    turnRetrying: e.turnRetrying === true,
    ...(e.snoozeRecords !== undefined ? { snoozeRecords: e.snoozeRecords } : {}),
  };
  const end = e.chatStatus?.lastEnd;
  if (end) noteTurnEnd(w, end.turnId, end);
  if (!isHostAway(chatStatus)) clearTransientErrors(w, retried);
  const state = chatStatus?.state;
  if (state === 'running') resumeFailedTurn(w);
  // An idle chat holds nothing behind a turn; `chat.dequeued` is live-only, so a missed one would leave a message queued.
  if (state === 'idle') {
    w.tail = w.tail.map((x) => {
      if (!x.queued) return x;
      const next = { ...x, queued: false };
      w.held.byKey.set(x.key, next);
      return next;
    });
  }
}

function onStopped(w: Work, e: Of<'chat.stopped'>): void {
  // The reply stopped mid-stream: settle it so the caret goes away.
  const held = w.held.streaming === null ? undefined : get(w, w.held.streaming);
  if (held) {
    w.held.streaming = null;
    replace(w, held, { ...held, streaming: false });
  }
  // A stop with nothing before it has nothing to follow; the chat's status still states it.
  if (e.turnId !== undefined && e.cause !== undefined && w.live.length > 0) {
    noteTurnEnd(w, e.turnId, {
      cause: e.cause,
      ...(e.stoppedBy !== undefined ? { stoppedBy: e.stoppedBy } : {}),
    });
  }
}

// -------------------------------------------------------------------- queue

function onQueued(w: Work, e: Of<'chat.queued'>): void {
  const held = get(w, e.localId);
  const flags = {
    ...(e.ownTurn ? { queuedOwnTurn: true } : {}),
    ...(e.delivery ? { delivery: e.delivery } : {}),
  };
  if (held?.localId !== undefined) {
    // The host re-announcing an edit keeps the turn's place in the queue; a first word is delivery.
    replace(
      w,
      held,
      held.queued
        ? { ...held, content: e.message, ...flags }
        : { ...held, queued: true, ...flags, deliveryPending: false, deliveryFailed: false },
    );
  } else if (!held && !w.held.known.has(e.localId)) {
    // A settled turn's late announcement is ignored.
    know(w, e.localId);
    park(w, {
      key: e.localId,
      seq: OUT_OF_BAND_SEQ,
      rank: OUT_OF_BAND_SEQ,
      kind: 'message',
      role: 'user',
      content: e.message,
      localId: e.localId,
      queued: true,
      ...flags,
    });
  }
}

function onDequeued(w: Work, e: Of<'chat.dequeued'>): void {
  const held = w.tail.find((x) => x.localId === e.localId);
  if (!held) return;
  if (e.reason === 'cancelled') remove(w, held);
  else replace(w, held, { ...held, queued: false });
}

// ------------------------------------------------------------------- others

function onToolCall(w: Work, e: Of<'chat.tool_call'>): void {
  // A call's identity is its callId: a re-delivery at another seq is not a second row.
  const attempt = attemptAt(w, e.seq);
  appendOnce(w, {
    key: `t${e.callId}`,
    seq: e.seq,
    rank: e.seq,
    kind: 'tool_call',
    tool: e.tool,
    toolArgs: e.args,
    callId: e.callId,
    ...(e.startedAt !== undefined ? { startedAt: e.startedAt } : {}),
    ...(attempt === undefined ? {} : { attempt }),
  });
}

function onToolResult(w: Work, e: Of<'chat.tool_result'>): void {
  if (w.held.results.has(e.callId)) return;
  w.held.results.set(e.callId, {
    key: `r${e.callId}`,
    seq: e.seq,
    rank: e.seq,
    kind: 'tool_result',
    tool: e.tool,
    toolResult: e.result,
    ...(e.isError === true ? { toolIsError: true } : {}),
    callId: e.callId,
  });
  const call = get(w, `t${e.callId}`);
  if (call) w.dirty.push(call.rank);
}

function onArtifact(w: Work, e: Of<'chat.artifact'>): void {
  const key = `a${e.artifactId}`;
  const held = get(w, key);
  const entry: Entry = {
    key,
    seq: e.seq,
    rank: held?.rank ?? e.seq,
    kind: 'artifact',
    artifactId: e.artifactId,
    artifactTitle: e.title,
    artifactUrl: e.url,
    artifactPath: e.path,
    messageAt: e.updatedAt,
  };
  // A republish (same artifactId) replaces its card in place.
  if (!held) return insert(w, entry);
  replace(w, held, entry);
  w.republished.push(e.url);
}

function onNote(w: Work, e: Of<'chat.note'>): void {
  appendOnce(w, {
    key: `n${e.seq}`,
    seq: e.seq,
    rank: e.seq,
    kind: 'note',
    noteLabel: e.label,
    content: e.text,
  });
}

function onGoalEvent(w: Work, e: Of<'chat.goal_event'>): void {
  appendOnce(w, { key: `ge${e.seq}`, seq: e.seq, rank: e.seq, kind: 'goal_event', goalEvent: e });
}

function onPermissionRequest(w: Work, e: Of<'chat.permission_request'>): void {
  // A side branch's own question goes to the side panel, not the main transcript.
  if (e.branchId !== undefined && e.branchId !== w.facts.activeBranchId) return;
  const entry: Entry = {
    key: `p${e.requestId}`,
    seq: e.seq,
    rank: e.seq,
    kind: 'permission',
    tool: e.request.tool,
    requestId: e.requestId,
    permissionDescription: e.request.description,
    toolArgs: e.request.args,
    ...(e.expiry !== undefined ? { permissionExpiry: e.expiry } : {}),
  };
  if (appendOnce(w, entry) && e.request.tool === ASK_USER_QUESTION) w.held.askCards.push(entry);
}

function onPermissionResponse(w: Work, e: Of<'chat.permission_response'>): void {
  const held = get(w, `p${e.requestId}`);
  if (!held) return;
  const decision = e.decision === 'deny' || e.approve === false ? 'deny' : 'approve';
  replace(
    w,
    held,
    held.permissionResolved === 'approve' && decision === 'deny'
      ? { ...held, permissionCancelled: true }
      : {
          ...held,
          permissionResolved: decision,
          ...(e.answers !== undefined ? { permissionAnswers: e.answers } : {}),
        },
  );
  // The calls the card covers are drawn or hidden by how it was answered.
  if (held.tool !== ASK_USER_QUESTION) return;
  for (let i = upperBound(w.live, held.rank); i < w.live.length; i++) {
    const next = w.live[i]!;
    if (next.kind === 'permission') break;
    if (next.kind === 'tool_call' && next.tool === ASK_USER_QUESTION) w.dirty.push(next.rank);
  }
}

function onPermissionExpiry(w: Work, e: Of<'chat.permission_expiry_update'>): void {
  const held = get(w, `p${e.requestId}`);
  if (held && !held.permissionResolved) replace(w, held, { ...held, permissionExpiry: e.expiry });
}

function onVoiceHandoff(w: Work, e: Of<'chat.voice_handoff'>): void {
  // A replayed older state never overwrites a newer one.
  if ((w.held.handoffs.get(e.rowSeq)?.seq ?? -1) > e.seq) return;
  const { type: _t, chatId: _c, branchId: _b, ...view } = e;
  const answers = [
    ...(w.held.handoffs.get(e.rowSeq)?.answerSeqs ?? []),
    ...(view.answerSeqs ?? []),
  ];
  w.held.handoffs.set(e.rowSeq, view);
  for (const seq of answers) w.held.answers.add(seq);
  for (const seq of [e.rowSeq, ...answers]) w.dirty.push(seq);
}

/** Apply one event to the working copy; events about nothing a transcript draws change nothing. */
export function fold(w: Work, event: WireEvent): void {
  switch (event.type) {
    case 'chat.message':
      return onMessage(w, event);
    case 'chat.message_delta':
      return onDelta(w, event);
    case 'chat.error':
      return onError(w, event);
    case 'chat.tool_call':
      return onToolCall(w, event);
    case 'chat.tool_result':
      return onToolResult(w, event);
    case 'chat.artifact':
      return onArtifact(w, event);
    case 'chat.note':
      return onNote(w, event);
    case 'chat.goal_event':
      return onGoalEvent(w, event);
    case 'chat.permission_request':
      return onPermissionRequest(w, event);
    case 'chat.permission_response':
      return onPermissionResponse(w, event);
    case 'chat.permission_expiry_update':
      return onPermissionExpiry(w, event);
    case 'chat.queued':
      return onQueued(w, event);
    case 'chat.dequeued':
      return onDequeued(w, event);
    case 'chat.stopped':
      return onStopped(w, event);
    case 'chat.state':
      return onState(w, event);
    case 'chat.voice_handoff':
      return onVoiceHandoff(w, event);
    default:
  }
}

/** The entry carries a provider id, so an edit or side thread can fork at it (spec/04 § Forking). */
export function markBranchable(w: Work, event: WireEvent): void {
  const { branchable, seq } = event as { branchable?: unknown; seq?: unknown };
  if (branchable !== true || typeof seq !== 'number') return;
  for (let i = w.live.length - 1; i >= 0 && w.live[i]!.rank >= seq; i--) {
    const e = w.live[i]!;
    if (e.seq === seq && !e.branchable) return replace(w, e, { ...e, branchable: true });
  }
}
