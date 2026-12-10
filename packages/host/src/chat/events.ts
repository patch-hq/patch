import {
  LOGGED_EVENT_TYPES,
  OUT_OF_BAND_SEQ,
  isOutboxEvent,
  type ChatMessageEvent,
  type LoggedEvent,
  type NativeRef,
  type StoppedBy,
  type SystemLine,
  type TurnOutcome,
  type WireEvent,
} from '@patch/wire';
import { heldMessageExpiredText } from '@patch/wire';
import { ChatLog, HistoryWriteError } from '../chatLog.js';
import type { NoteItem } from '../notes.js';
import { recordEntries, restartResendAsOwnMessage } from '../recordEntries.js';
import { eventIdentity, identityHash } from '../history.js';
import type { ChatContext, ChatOpts } from './context.js';
import { ChatNotFoundError } from './errors.js';
import type { TurnError } from '../providerError.js';

export type ChatEventsHost = Pick<
  ChatContext,
  | 'chatLog'
  | 'chatState'
  | 'metaStore'
  | 'logger'
  | 'now'
  | 'turnControl'
  | 'delegates'
  | 'permissions'
  | 'toolRuns'
  | 'agentHooks'
> & { readonly opts: Pick<ChatOpts, 'emit'> };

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
type RecordOptions = {
  seq?: number;
  sync?: boolean;
  nativeRef?: NativeRef;
  dedupeKey?: string;
  branchId?: string;
  turnId?: string;
};

/** What the caller knows of where an event belongs; without it the chat's active track and no harness message. */
export interface EmitContext {
  branchId?: string;
  /** The turn the event belongs to, when more than one of the chat's turns is open. */
  turnId?: string;
  /** The side branch the turn runs on, when it is not the chat's own turn. */
  track?: string;
  /** Logged, not sent: a side branch reaches surfaces through the log's record of it. */
  quiet?: boolean;
  ref?: NativeRef;
}

function trackKey(chatId: string, track: string | undefined): string {
  return track === undefined ? chatId : `${chatId}::${track}`;
}

/** The notices the host raises itself, outside any turn; a module's port leaves them out. */
type HostOnly =
  | 'heldInputExpired'
  | 'hostOffline'
  | 'artifact'
  | 'reapRefused'
  | 'notes'
  | 'recordForImport'
  | 'delegateRecordForImport';

/** What a module needs of the chat's events. */
export type ChatEventsPort = { [K in Exclude<keyof ChatEvents, HostOnly>]: ChatEvents[K] };

/** The one place a chat's events become history and wire traffic. */
export class ChatEvents {
  private readonly branchIds = new Map<string, string>();
  private readonly historyFailures = new Map<string, HistoryWriteError>();

  constructor(private readonly host: ChatEventsHost) {}

  /** The history log is the seq authority (spec/02 § Sequence durability). */
  nextSeq(chatId: string, ctx?: EmitContext): number {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new Error(`bumpSeq: unknown chatId ${chatId}`);
    const seq = this.host.chatLog.allocate(
      chatId,
      state.nextSeq,
      ctx?.branchId ?? this.branchIdFor(chatId),
    );
    state.nextSeq = seq + 1;
    state.lastUpdated = this.host.now();
    return seq;
  }

  /** A seq for a `chat.error` sent outside a running query; an unknown chat gets OUT_OF_BAND_SEQ, which is not replayable. */
  allocErrorSeq(chatId: string): number {
    if (!this.host.chatState.has(chatId)) return OUT_OF_BAND_SEQ;
    const seq = this.nextSeq(chatId);
    // The caller sends this itself, so only this puts its seq in the log.
    this.host.chatLog.reserve(chatId, seq, this.branchIdFor(chatId));
    return seq;
  }

  /** `sessionId` is not mirrored: it is written where it changes, and re-asserting it here would clobber a clear. */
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

  flush(): void {
    // Rewriting every loaded chat froze the event loop for 10-49 s.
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
    const cached = this.branchIds.get(chatId);
    if (cached !== undefined) return cached;
    const meta = this.host.metaStore.read(chatId);
    const currentSessionId = this.host.chatState.get(chatId)?.sessionId;
    // The resumed session names the track (spec/04 § Branching): `activeBranchId`
    // moves when `forkChat` is called, long before the fork runs. A branch with
    // no session yet falls to `activeBranchId`.
    const bySession = currentSessionId
      ? meta?.branches?.find((b) => b.sessionId === currentSessionId)?.branchId
      : undefined;
    const branchId = bySession ?? meta?.activeBranchId ?? `${chatId}-b0`;
    this.branchIds.set(chatId, branchId);
    return branchId;
  }

  forgetBranch(chatId: string): void {
    this.branchIds.delete(chatId);
  }

  historyFailure(chatId: string, track?: string): HistoryWriteError | undefined {
    return this.historyFailures.get(trackKey(chatId, track));
  }

  record(chatId: string, body: RecordBody, o: RecordOptions = {}, track?: string): boolean {
    try {
      return this.host.chatLog.append(chatId, body, { branchId: this.branchIdFor(chatId), ...o });
    } catch (err) {
      if (err instanceof HistoryWriteError) this.noteHistoryFailure(chatId, err, track);
      throw err;
    }
  }

  private noteHistoryFailure(chatId: string, err: HistoryWriteError, track?: string): void {
    this.host.logger.error({ chatId, err: err.message }, 'history log append failed');
    const key = trackKey(chatId, track);
    if (
      this.host.turnControl.runOf(chatId, track) !== undefined &&
      !this.historyFailures.has(key)
    ) {
      this.historyFailures.set(key, err);
      this.host.turnControl.end(chatId, { cause: 'failed' }, track);
    }
  }

  /** Never throws: the turn is already over, and a log that cannot take this has failed it loudly. */
  closeTurn(
    chatId: string,
    outcome: TurnOutcome,
    error: TurnError | undefined,
    usage: Record<string, unknown> | undefined,
    stoppedBy?: StoppedBy,
    ctx?: EmitContext,
  ): void {
    this.historyFailures.delete(trackKey(chatId, ctx?.track));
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
        {
          branchId: ctx?.branchId ?? this.branchIdFor(chatId),
          sync: true,
          ...(ctx?.turnId !== undefined ? { turnId: ctx.turnId } : {}),
        },
      );
    } catch (err) {
      this.host.logger.error(
        { chatId, outcome, err: (err as Error).message },
        'history log: could not record the end of a turn',
      );
    }
    this.host.chatLog.endTurn(chatId, ctx?.turnId);
  }

  /** Show on the chat that something done in the background failed, and log it. */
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

  /** Log a seq'd event BEFORE anyone sees it (spec/04 § History); false for a harness re-send, which is not shown either. */
  private logEmitted(
    chatId: string,
    event: WireEvent,
    seq: number,
    ctx: EmitContext | undefined,
  ): false | { nativeRef?: NativeRef; branchId?: string } {
    const where = {
      ...(ctx?.branchId !== undefined ? { branchId: ctx.branchId } : {}),
      ...(ctx?.turnId !== undefined ? { turnId: ctx.turnId } : {}),
    };
    if (isLoggedEvent(event)) {
      const ref = event.type === 'chat.tool_run_summary' ? undefined : ctx?.ref;
      const logged = this.record(
        chatId,
        { k: 'event', event: stripSurfaceId(event) },
        {
          seq,
          ...where,
          // A person's message is the one thing that cannot be regenerated.
          sync: event.type === 'chat.message' && event.role === 'user',
          ...(ref !== undefined ? { nativeRef: ref, dedupeKey: nativeDedupeKey(ref, event) } : {}),
        },
        ctx?.track,
      );
      if (!logged) return false;
      const branchId = ctx?.branchId ?? this.branchIdFor(chatId);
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
        { seq, ...where },
        ctx?.track,
      );
      return {};
    }
    this.record(chatId, { k: 'seq.reserve' }, { seq, ...where }, ctx?.track);
    return {};
  }

  /**
   * One line in the chat's record, from Patch and not the agent. `line` is what it is, or null for
   * a recovery record, which surfaces no longer draw and only older clients read; `content` and
   * `extra` carry the same thing in the fields a surface that predates `line` reads.
   */
  notice(
    chatId: string,
    content: string,
    line: SystemLine | null,
    extra: Partial<ChatMessageEvent> = {},
    ctx?: EmitContext,
  ): void {
    this.emit(
      {
        type: 'chat.message',
        chatId,
        role: 'system',
        content,
        ...(line !== null ? { line } : {}),
        ...extra,
        seq: this.nextSeq(chatId, ctx),
        createdAt: this.host.now(),
      },
      { ctx },
    );
  }

  emit(event: WireEvent, o: { skipHistory?: boolean; ctx?: EmitContext } = {}): void {
    const skipHistory = o.skipHistory === true;
    this.host.permissions.noteEcho(event);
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
      const logged = this.logEmitted(chatId, event, seq, o.ctx);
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
    if (o.ctx?.quiet) return;
    const stamped = (e: WireEvent): WireEvent =>
      ({
        ...e,
        ...(nativeRef !== undefined ? { nativeRef } : {}),
        ...(branchId !== undefined ? { branchId } : {}),
      }) as WireEvent;
    // spec/02 § Background work: a subagent's entries reach the server only wrapped with their parent.
    const subagent =
      typeof chatId === 'string' ? this.host.chatState.get(chatId)?.subagent : undefined;
    if (subagent) {
      this.host.delegates.noteActivity(chatId as string);
      if (isOutboxEvent(event)) {
        this.host.opts.emit({
          type: 'host.delegate_entry',
          parentChatId: subagent.parentChatId,
          event: stamped(event),
        } as WireEvent);
      }
    } else {
      this.host.opts.emit(stamped(event));
    }
    if (!skipHistory) this.host.toolRuns.track(event);
    if (subagent) return;
    if (event.type === 'chat.tool_call')
      this.host.agentHooks.noteToolCall(event.chatId, event.tool);
    this.host.toolRuns.trackBash(event);
  }
  /** A held message that expired, said in the chat it was for. */
  heldInputExpired(chatId: string, text: string, hostName: string): void {
    if (!this.host.chatState.get(chatId)) {
      this.host.logger.warn(
        { chatId },
        'held message expired for a chat this host does not have — nothing to record it in',
      );
      return;
    }
    this.emit({
      type: 'chat.error',
      chatId,
      error: { code: 'held_message_expired', message: heldMessageExpiredText(hostName, text) },
      seq: this.nextSeq(chatId),
    });
  }

  hostOffline(chatId: string, hostName: string, from: number, to: number): void {
    if (!this.host.chatState.get(chatId)) {
      this.host.logger.warn({ chatId }, 'host offline span for a chat this host does not have');
      return;
    }
    this.notice(
      chatId,
      '',
      { type: 'host_offline', hostName, from, to },
      { hostOffline: { hostName, from, to } },
    );
  }

  /**
   * Stamp a published artifact into the chat's stream (spec/14 § Artifacts). Slim by design — the
   * page body stays on the server; this carries only the URL to fetch it from.
   */
  artifact(
    chatId: string,
    a: { artifactId: string; title: string; url: string; path: string },
  ): number {
    const seq = this.nextSeq(chatId);
    this.emit({
      type: 'chat.artifact',
      chatId,
      artifactId: a.artifactId,
      title: a.title,
      url: a.url,
      path: a.path,
      updatedAt: this.host.now(),
      seq,
    });
    return seq;
  }

  /** The notes a message carries, each as its own `chat.note` entry (spec/04 § Notes). */
  notes(chatId: string, notes: NoteItem[], ctx?: EmitContext): void {
    for (const note of notes) {
      this.emit(
        {
          type: 'chat.note',
          chatId,
          label: note.label,
          text: note.text,
          seq: this.nextSeq(chatId, ctx),
          createdAt: this.host.now(),
        },
        { ctx },
      );
    }
  }

  /**
   * Say, in the chat, that its Claude process group could not be reaped, so what the turn started
   * may still be running. Arrives after the turn has ended, from a timer — a chat deleted in the
   * meantime only gets the log.
   */
  reapRefused(chatId: string, message: string): void {
    this.host.logger.error({ chatId }, message);
    if (!this.host.chatState.has(chatId)) return;
    const text =
      `The host could not stop the processes this chat's last turn started ` +
      `(${message}). They may still be running on this host.`;
    this.notice(chatId, text, { type: 'notice', text });
  }

  /**
   * The chat's whole record as the server takes it, for the one-time record import (spec/01 § Chat
   * record): every entry of its log, whole and with its provider id and branch, every turn boundary and
   * every settled question.
   */
  recordForImport(chatId: string): WireEvent[] {
    const { host } = this;
    host.chatState.require(chatId);
    return this.readRecord(chatId);
  }

  /**
   * A `patch_agent` subagent's whole record for the one-time subagent import (`01-server.md` § Record
   * import), read straight from its log on disk. A subagent the host is not holding is NOT loaded to do
   * it (spec/02 § Chat loading), and its log is released again afterwards. Throws `ChatNotFoundError`
   * for a chat that is not a subagent on this host.
   */
  delegateRecordForImport(chatId: string): WireEvent[] {
    const { host } = this;
    if (host.chatState.loaded(chatId)) return this.recordForImport(chatId);
    if (!host.metaStore.read(chatId)?.subagent) throw new ChatNotFoundError(chatId);
    const logWasOpen = host.chatLog.isOpen(chatId);
    try {
      return this.readRecord(chatId);
    } finally {
      if (!logWasOpen) host.chatLog.close(chatId);
    }
  }

  private readRecord(chatId: string): WireEvent[] {
    const { host } = this;
    let unreadable = 0;
    const entries = recordEntries(chatId, host.chatLog.read(chatId), {
      rehydrate: (result) => host.chatLog.rehydrate(result),
      onUnreadable: () => {
        unreadable += 1;
      },
    });
    if (unreadable > 0) {
      host.logger.warn(
        { chatId, unreadable },
        'record import: tool results whose stored body is missing are sent as references',
      );
    }
    // An old chat's restart re-sends read as their own messages in the record, as they do in a chat
    // written since (`restartResendAsOwnMessage`).
    const restartState = { afterMarker: false };
    return entries.map((e) => restartResendAsOwnMessage(e, restartState));
  }
}
