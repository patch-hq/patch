import type { Logger } from 'pino';
import {
  LOGGED_EVENT_TYPES,
  OUT_OF_BAND_SEQ,
  isOutboxEvent,
  type ChatErrorCode,
  type LoggedEvent,
  type NativeRef,
  type StoppedBy,
  type TurnOutcome,
  type WireEvent,
} from '@patch/wire';
import { ChatLog, HistoryWriteError } from '../chatLog.js';
import type { ChatStateMap } from '../chatState.js';
import { eventIdentity, identityHash } from '../history.js';
import type { MetaStore } from '../meta.js';

export interface ChatEventsHost {
  readonly chatLog: ChatLog;
  readonly chatState: ChatStateMap;
  readonly metaStore: MetaStore;
  readonly logger: Logger;
  now(): number;
  /** Hand an event to the outbox. */
  send(event: WireEvent): void;
  turnRunning(chatId: string): boolean;
  /** End the running turn as failed (a history write could not be made). */
  failTurn(chatId: string): void;
  /** A subagent produced an event. */
  onSubagentActivity(chatId: string): void;
  /** Runs first on every event, before it is logged. */
  beforeLog(event: WireEvent): void;
  /** Runs on every event that was sent, in the order the composition root lists. */
  afterSend(event: WireEvent, ctx: { skipHistory: boolean; subagent: boolean }): void;
}

function isLoggedEvent(ev: WireEvent): ev is LoggedEvent {
  return LOGGED_EVENT_TYPES.has(ev.type as LoggedEvent['type']);
}

/** The event as history keeps it: routing to one surface is not part of it. */
function stripSurfaceId(ev: LoggedEvent): LoggedEvent {
  if (!('forSurfaceId' in ev)) return ev;
  const { forSurfaceId: _drop, ...rest } = ev;
  void _drop;
  return rest as LoggedEvent;
}

/** What names one harness message's event in the log, so a re-send of it is recognised. */
export function nativeDedupeKey(ref: NativeRef, event: WireEvent): string {
  return `${ref.harness}:${ref.id}:${identityHash(eventIdentity(event) ?? event.type)}`;
}

/** `stoppedBy` on a turn-end record, when it has one. */
export function stoppedByField(by: StoppedBy | undefined): { stoppedBy?: StoppedBy } {
  return by === undefined ? {} : { stoppedBy: by };
}

type RecordBody = Parameters<ChatLog['append']>[1];
type RecordOptions = { seq?: number; sync?: boolean; nativeRef?: NativeRef; dedupeKey?: string };

/**
 * The one place a chat's events become history and wire traffic: it allocates
 * seqs, stamps the track each record belongs to, writes the history log before
 * anything is shown, and routes a subagent's events to its parent.
 */
export class ChatEvents {
  /** Branch a chat's records are stamped with when no turn is running. */
  private readonly branchIds = new Map<string, string>();
  /** Branch of the running turn: it keeps its track even if a fork makes another active. */
  private readonly turnBranches = new Map<string, string>();
  /** The harness's own id for the message being handled. */
  private readonly envelopeRefs = new Map<string, NativeRef>();
  private readonly historyFailures = new Map<string, HistoryWriteError>();

  constructor(private readonly host: ChatEventsHost) {}

  /** Allocate the next persisted seq. The history log is the seq authority (spec/02 § Sequence durability). */
  nextSeq(chatId: string): number {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new Error(`bumpSeq: unknown chatId ${chatId}`);
    const seq = this.host.chatLog.allocate(chatId, state.nextSeq, this.branchIdFor(chatId));
    state.nextSeq = seq + 1;
    state.lastUpdated = this.host.now();
    return seq;
  }

  /**
   * A seq for a `chat.error` the host sends itself, outside a running query. An
   * unknown chat gets OUT_OF_BAND_SEQ, which a surface must not treat as replayable.
   */
  allocErrorSeq(chatId: string): number {
    if (!this.host.chatState.has(chatId)) return OUT_OF_BAND_SEQ;
    const seq = this.nextSeq(chatId);
    // The caller sends this error itself rather than through `emit`, so nothing
    // else will ever put its seq in the history log.
    this.host.chatLog.reserve(chatId, seq, this.branchIdFor(chatId));
    return seq;
  }

  /**
   * Mirror the chat's seq position into meta.json when a turn settles and on
   * shutdown; the log already holds every seq. `sessionId` is not mirrored: it is
   * written where it changes, and re-asserting it here would clobber a clear.
   */
  mirrorSeq(chatId: string): void {
    const state = this.host.chatState.get(chatId);
    if (!state || !this.host.metaStore.read(chatId)) return;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      nextSeq: state.nextSeq,
      updatedAt: state.lastUpdated,
    }));
    this.host.chatState.noteMirrored(chatId);
  }

  /** Make the history log durable and release it (shutdown). */
  flush(): void {
    // Only chats that moved since meta.json last held them: rewriting all of a
    // host's loaded chats froze the event loop for 10-49 s.
    for (const state of this.host.chatState.list()) {
      if (!this.host.chatState.needsMirror(state.chatId)) continue;
      try {
        this.mirrorSeq(state.chatId);
      } catch (err) {
        this.host.logger.error(
          { chatId: state.chatId, err },
          'shutdown: could not mirror seq to meta',
        );
      }
    }
    this.host.chatLog.closeAll();
  }

  branchIdFor(chatId: string): string {
    const turnBranch = this.turnBranches.get(chatId);
    if (turnBranch !== undefined) return turnBranch;
    const cached = this.branchIds.get(chatId);
    if (cached !== undefined) return cached;
    const meta = this.host.metaStore.read(chatId);
    const currentSessionId = this.host.chatState.get(chatId)?.sessionId;
    // The session being resumed names the track (spec/04 § Branching): it changes
    // only once a fork's own turn completes, whereas `activeBranchId` changes the
    // moment `forkChat` is called, possibly long before the fork runs. A branch
    // with no session yet has nothing to match and falls to `activeBranchId`.
    const bySession = currentSessionId
      ? meta?.branches?.find((b) => b.sessionId === currentSessionId)?.branchId
      : undefined;
    const branchId = bySession ?? meta?.activeBranchId ?? `${chatId}-b0`;
    this.branchIds.set(chatId, branchId);
    return branchId;
  }

  /** The cached track is stale (a fork, a branch switch, a new turn). */
  forgetBranch(chatId: string): void {
    this.branchIds.delete(chatId);
  }

  /** The turn about to run belongs to `branchId`, whatever becomes active meanwhile. */
  pinTurnBranch(chatId: string, branchId: string): void {
    this.turnBranches.set(chatId, branchId);
  }

  setEnvelopeRef(chatId: string, ref: NativeRef): void {
    this.envelopeRefs.set(chatId, ref);
  }

  envelopeRef(chatId: string): NativeRef | undefined {
    return this.envelopeRefs.get(chatId);
  }

  clearEnvelopeRef(chatId: string): void {
    this.envelopeRefs.delete(chatId);
  }

  /** The history write that failed the running turn, if one did. */
  historyFailure(chatId: string): HistoryWriteError | undefined {
    return this.historyFailures.get(chatId);
  }

  /** Append a record. A failed write on a running turn ends that turn. */
  record(chatId: string, body: RecordBody, o: RecordOptions = {}): boolean {
    try {
      return this.host.chatLog.append(chatId, body, { branchId: this.branchIdFor(chatId), ...o });
    } catch (err) {
      if (err instanceof HistoryWriteError) this.noteHistoryFailure(chatId, err);
      throw err;
    }
  }

  private noteHistoryFailure(chatId: string, err: HistoryWriteError): void {
    this.host.logger.error({ chatId, err: err.message }, 'history log append failed');
    if (this.host.turnRunning(chatId) && !this.historyFailures.has(chatId)) {
      this.historyFailures.set(chatId, err);
      this.host.failTurn(chatId);
    }
  }

  /**
   * End the running turn in the history log. Never throws: the turn is already
   * over, and a log that cannot take this record has already failed it loudly.
   */
  closeTurn(
    chatId: string,
    outcome: TurnOutcome,
    error: { code: ChatErrorCode; message: string } | undefined,
    usage: Record<string, unknown> | undefined,
    stoppedBy?: StoppedBy,
  ): void {
    this.historyFailures.delete(chatId);
    try {
      this.host.chatLog.append(
        chatId,
        {
          k: 'turn.end',
          outcome,
          ...stoppedByField(stoppedBy),
          ...(error !== undefined ? { error } : {}),
          ...(usage !== undefined ? { usage } : {}),
        },
        { branchId: this.branchIdFor(chatId), sync: true },
      );
    } catch (err) {
      this.host.logger.error(
        { chatId, outcome, err: (err as Error).message },
        'history log: could not record the end of a turn',
      );
    }
    this.host.chatLog.endTurn(chatId);
    this.turnBranches.delete(chatId);
  }

  /**
   * Show on the chat that something done in the background failed: the error
   * lands in its transcript and as its last error, and is logged.
   */
  backgroundFailure(chatId: string, what: string, err: unknown): void {
    const message = `${what}: ${err instanceof Error ? err.message : String(err)}`;
    this.host.logger.warn({ chatId, err }, message);
    if (!this.host.chatState.has(chatId)) return;
    this.emit({
      type: 'chat.error',
      chatId,
      error: { code: 'sdk_error', message },
      seq: this.nextSeq(chatId),
    });
    this.host.chatState.setLastError(chatId, { code: 'sdk_error', message, at: this.host.now() });
  }

  /**
   * Put a chat-scoped event with a seq into the history log BEFORE anyone sees it
   * (spec/04 § History). Returns false when it is a harness re-send of an event
   * this turn already logged, which is then not shown either.
   */
  private logEmitted(
    chatId: string,
    event: WireEvent,
    seq: number,
  ): false | { nativeRef?: NativeRef; branchId?: string } {
    if (isLoggedEvent(event)) {
      // A tool-run summary is Patch's own and belongs to no harness message.
      const ref =
        event.type === 'chat.tool_run_summary' ? undefined : this.envelopeRefs.get(chatId);
      const logged = this.record(
        chatId,
        { k: 'event', event: stripSurfaceId(event) },
        {
          seq,
          // A person's message is the one thing that cannot be regenerated.
          sync: event.type === 'chat.message' && event.role === 'user',
          ...(ref !== undefined ? { nativeRef: ref, dedupeKey: nativeDedupeKey(ref, event) } : {}),
        },
      );
      if (!logged) return false;
      const branchId = this.branchIdFor(chatId);
      return ref !== undefined ? { nativeRef: ref, branchId } : { branchId };
    }
    if (event.type === 'chat.permission_request') {
      this.record(
        chatId,
        {
          k: 'permission.request',
          requestId: event.requestId,
          tool: event.request.tool,
          args: event.request.args,
          ...(event.request.description !== undefined
            ? { description: event.request.description }
            : {}),
          ...(event.expiry !== undefined ? { expiresAt: event.expiry.at } : {}),
        },
        { seq },
      );
      return {};
    }
    this.record(chatId, { k: 'seq.reserve' }, { seq });
    return {};
  }

  emit(event: WireEvent, o: { skipHistory?: boolean } = {}): void {
    const skipHistory = o.skipHistory === true;
    this.host.beforeLog(event);
    const chatId = (event as { chatId?: unknown }).chatId;
    const seq = (event as { seq?: unknown }).seq;
    let nativeRef: NativeRef | undefined;
    let branchId: string | undefined;
    if (
      !skipHistory &&
      typeof chatId === 'string' &&
      chatId.length > 0 &&
      typeof seq === 'number' &&
      seq >= 0 &&
      this.host.chatState.has(chatId)
    ) {
      const logged = this.logEmitted(chatId, event, seq);
      if (!logged) {
        this.host.logger.info(
          { chatId, seq, type: event.type },
          'history: dropped a harness re-send of an event this turn already logged',
        );
        return;
      }
      nativeRef = logged.nativeRef;
      branchId = logged.branchId;
    }
    const stamped = (e: WireEvent): WireEvent =>
      nativeRef !== undefined || branchId !== undefined
        ? ({
            ...e,
            ...(nativeRef !== undefined ? { nativeRef } : {}),
            ...(branchId !== undefined ? { branchId } : {}),
          } as WireEvent)
        : e;
    // spec/02 § Native subagent dispatch — a `patch_delegate` subagent is invisible
    // to the user: its entries reach the server's record only wrapped with their
    // parent, and nothing else about it is sent (the server creates a sidebar row
    // only from `chat.spawned`).
    const subagent =
      typeof chatId === 'string' ? this.host.chatState.get(chatId)?.subagent : undefined;
    if (subagent) {
      this.host.onSubagentActivity(chatId as string);
      if (isOutboxEvent(event)) {
        this.host.send({
          type: 'host.delegate_entry',
          parentChatId: subagent.parentChatId,
          event: stamped(event),
        } as WireEvent);
      }
    } else {
      this.host.send(stamped(event));
    }
    this.host.afterSend(event, { skipHistory, subagent: subagent !== undefined });
  }
}
