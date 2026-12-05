import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import type { ChatPermissionRequestEvent, PermissionDecisionBy, WireEvent } from '@patch/wire';
import {
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
} from '@patch/wire';
import type { ChatStateMap, SdkPermissionMode } from '../chatState.js';
import type { MetaStore } from '../meta.js';
import { clearPendingDecision, persistPendingDecision } from '../pendingDecisions.js';
import type { ReleaseCause, TurnControl } from '../turnControl.js';
import type { ChatEvents, EmitContext } from './events.js';
import { KeyedTimers } from './keyedTimers.js';
import {
  PermissionEditInvalidError,
  computeEditInfo,
  resolveAbsForChat,
  updatedInputForPermissionEdit,
} from './permissionEdits.js';
import {
  ASK_USER_QUESTION,
  PERMISSION_STOPPED_MESSAGE,
  QUESTION_SUPERSEDED_MESSAGE,
  answerWindow,
  defaultDenyMessage,
  refusal,
  type PermissionDecision,
  type QuestionExpirySetting,
} from './permissionPolicy.js';

/** How many settled answers are remembered, to repeat the outcome to a surface that redelivers one. */
const SETTLED_ECHO_CAP = 200;

export interface PermissionsHost {
  readonly events: ChatEvents;
  readonly chatState: ChatStateMap;
  readonly turnControl: TurnControl;
  readonly metaStore: MetaStore;
  readonly logger: Logger;
  now(): number;
  emitState(chatId: string): void;
  /** The chat's permission mode, for deciding whether a call may be put to a person. */
  mode(chatId: string): SdkPermissionMode;
  /** Someone is at the other end of the chat who can answer. */
  attended(chatId: string): boolean;
  /** A request is about to wait on the user: bring the chat into the list. */
  surfaceForPrompt(chatId: string): void;
  /** A request on the chat was answered by a person or ran out, and none is left waiting. */
  promptEnded(chatId: string): void;
}

export interface PermissionResult {
  approve: boolean;
  updatedInput?: Record<string, unknown>;
  denyMessage?: string;
  /** "Allow all of this tool for the session" was picked. */
  sessionAllow?: boolean;
}

export interface PermissionAnswer {
  requestId: string;
  /** Only used to address the echo for a request this host no longer holds. */
  chatId?: string;
  decision: PermissionDecision;
  editedNewString?: string;
  /** Off the wire: what the agent is told. */
  denyMessage?: string;
  /** Off the wire: the user's own words on a deny. */
  userReason?: string;
  /** Off the wire: who decided. Absent → the user. */
  by?: PermissionDecisionBy;
}

interface Request {
  ev: ChatPermissionRequestEvent;
  /** Absolute path of the file an edit request would change, for the file browser's dirty marker. */
  editPath?: string;
  /** Unblocks the SDK's `canUseTool`; absent for a request raised without one (dev mock, injected). */
  gate?: (result: PermissionResult) => void;
  /** What the agent is told if the request runs out, fixed when it was asked. */
  expiredMessage?: string;
}

/**
 * Every approval and question a chat has put to the user and not had answered:
 * one record per request, the gate that holds the SDK on it, and the clock that
 * expires it. A request is announced only after its gate and durable record
 * exist, so a responder that answers at once always finds something to resolve.
 */
export class ChatPermissions {
  private readonly requests = new Map<string, Request>();
  private readonly echoes = new Map<string, WireEvent>();
  private readonly surfaceFocus = new Map<string, string | null>();
  private readonly timers = new KeyedTimers();
  private questionExpiry: QuestionExpirySetting = {
    enabled: true,
    seconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
    expiredPrompt: DEFAULT_QUESTION_EXPIRED_PROMPT,
  };

  constructor(private readonly host: PermissionsHost) {}

  dispose(): void {
    this.timers.dispose();
  }

  /** Throws on a window outside the wire's bounds: a clamp would leave Settings showing a number the host is not running. */
  setQuestionExpiry(next: { enabled?: boolean; seconds?: number; expiredPrompt?: string }): void {
    if (next.seconds !== undefined) {
      if (
        !Number.isInteger(next.seconds) ||
        next.seconds < QUESTION_EXPIRY_SECONDS_MIN ||
        next.seconds > QUESTION_EXPIRY_SECONDS_MAX
      ) {
        throw new Error(
          `question expiry must be a whole number of seconds between ${QUESTION_EXPIRY_SECONDS_MIN} and ${QUESTION_EXPIRY_SECONDS_MAX}, got ${next.seconds}`,
        );
      }
      this.questionExpiry.seconds = next.seconds;
    }
    if (next.enabled !== undefined) this.questionExpiry.enabled = next.enabled;
    if (next.expiredPrompt !== undefined) this.questionExpiry.expiredPrompt = next.expiredPrompt;
  }

  questionExpirySetting(): { enabled: boolean; seconds: number } {
    return { enabled: this.questionExpiry.enabled, seconds: this.questionExpiry.seconds };
  }

  /** The requests outstanding on `chatId`, oldest first. */
  requestsFor(chatId: string): ChatPermissionRequestEvent[] {
    const out: ChatPermissionRequestEvent[] = [];
    for (const r of this.requests.values()) if (r.ev.chatId === chatId) out.push(r.ev);
    return out;
  }

  hasPending(chatId: string): boolean {
    return this.requestsFor(chatId).length > 0;
  }

  /** The most recent request outstanding on `chatId`, for a spoken yes/no. */
  pendingFor(chatId: string): string | undefined {
    return this.requestsFor(chatId).at(-1)?.requestId;
  }

  /** Files the agent has proposed to edit and the user has not yet approved. */
  dirtyFilePaths(chatId: string): Set<string> {
    const out = new Set<string>();
    for (const r of this.requests.values()) {
      if (r.ev.chatId === chatId && r.editPath) out.add(r.editPath);
    }
    return out;
  }

  /** The SDK's `canUseTool`: resolves when the user (or a clock, or the turn ending) answers. */
  request(
    chatId: string,
    tool: string,
    args: Record<string, unknown>,
    description: string | undefined,
    branchId?: string,
    decisionReason?: string,
    ctx?: EmitContext,
  ): Promise<PermissionResult> {
    const mode = this.host.mode(chatId);
    const refused = refusal({
      tool,
      mode,
      subagent: this.host.chatState.get(chatId)?.subagent !== undefined,
      attended: this.host.attended(chatId),
      ...(decisionReason !== undefined ? { decisionReason } : {}),
    });
    if (refused) {
      this.host.logger.warn({ chatId, tool }, refused.log);
      return Promise.resolve({ approve: false, denyMessage: refused.message });
    }
    if (tool === 'Bash') {
      this.host.logger.warn(
        { chatId, tool, mode, decisionReason, description, command: args['command'] },
        'Bash escalated to a human permission ask',
      );
    }
    // The SDK's own reason is the only explanation for a card nobody expected.
    const shown = description ?? decisionReason;
    return new Promise<PermissionResult>((gate) => {
      this.raise(
        chatId,
        { requestId: randomUUID(), tool, args, description: shown },
        branchId,
        gate,
        ctx,
      );
    });
  }

  /** Announce a request on `chatId` and hold it until it is answered. */
  raise(
    chatId: string,
    perm: { requestId: string; tool: string; args: unknown; description?: string | undefined },
    branchId?: string,
    gate?: (result: PermissionResult) => void,
    ctx?: EmitContext,
  ): void {
    const { requestId, tool } = perm;
    persistPendingDecision(dirname(this.host.metaStore.pathFor(chatId)), {
      requestId,
      tool,
      args:
        perm.args && typeof perm.args === 'object' ? (perm.args as Record<string, unknown>) : {},
      ...(perm.description !== undefined ? { description: perm.description } : {}),
      createdAt: this.host.now(),
    });
    const edit = computeEditInfo(
      tool,
      perm.args && typeof perm.args === 'object' ? (perm.args as Record<string, unknown>) : {},
    );
    const window = answerWindow(tool, this.questionExpiry);
    const resolvedBranch = branchId ?? ctx?.branchId ?? this.host.events.branchIdFor(chatId);
    const isActive =
      resolvedBranch === (this.host.metaStore.read(chatId)?.activeBranchId ?? resolvedBranch);
    const ev: ChatPermissionRequestEvent = {
      type: 'chat.permission_request',
      chatId,
      requestId,
      request: {
        tool,
        args: perm.args,
        ...(perm.description !== undefined ? { description: perm.description } : {}),
        ...(edit ? { proposedDiff: edit.proposedDiff } : {}),
      },
      seq: this.host.events.nextSeq(chatId, ctx),
      ...(window
        ? { expiry: { at: this.host.now() + window.timeoutMs, windowMs: window.timeoutMs } }
        : {}),
      ...(isActive ? {} : { branchId: resolvedBranch }),
    };
    this.requests.set(requestId, {
      ev,
      ...(edit
        ? {
            editPath: resolveAbsForChat(
              this.host.chatState.get(chatId)?.folder ?? '',
              edit.filePath,
            ),
          }
        : {}),
      ...(gate ? { gate } : {}),
      ...(window ? { expiredMessage: window.denyMessage } : {}),
    });
    const question = tool === ASK_USER_QUESTION;
    this.host.turnControl.register(chatId, {
      id: requestId,
      kind: question ? 'question' : 'permission',
      outlivesTurn: true,
      // A message answers a question; an approval is a turn paused on purpose.
      ...(question ? { message: 'answers' as const } : {}),
      ...(ev.branchId !== undefined ? { branchId: ev.branchId } : {}),
      release: (cause) => this.release(chatId, requestId, cause),
    });
    this.host.events.emit(ev, { ctx });
    // A side branch's request raises the chat's aggregate status only.
    if (isActive) this.host.chatState.setActivity(chatId, 'awaiting-permission');
    this.host.surfaceForPrompt(chatId);
    this.host.emitState(chatId);
    if (window) {
      this.arm(requestId, window.timeoutMs, false);
      if (question && this.isFocused(chatId)) this.refreshQuestion(chatId);
    }
  }

  /** Dev/test seam: raise a request exactly as a real one is, with no gate behind it. */
  inject(chatId: string, tool: string, description: string): string | undefined {
    if (!this.host.chatState.has(chatId)) {
      this.host.logger.warn({ chatId }, 'injected permission request: unknown chatId');
      return undefined;
    }
    const requestId = `diag-perm-${this.host.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.raise(chatId, { requestId, tool, args: {}, description });
    return requestId;
  }

  /** The surface (or the voice path, a clock, the turn control) answered `requestId`. */
  respond(ans: PermissionAnswer): void {
    const req = this.requests.get(ans.requestId);
    this.host.logger.info(
      {
        requestId: ans.requestId,
        chatId: ans.chatId,
        decision: ans.decision,
        by: ans.by ?? 'user',
        held: req !== undefined,
        settledAs: (this.echoes.get(ans.requestId) as { decision?: string } | undefined)?.decision,
      },
      'permission answer received',
    );
    if (!req) {
      this.redeliver(ans);
      return;
    }
    const { chatId, requestId } = req.ev;
    const tool = req.ev.request.tool;
    this.requests.delete(requestId);
    this.timers.clear(requestId);
    this.host.turnControl.unregister(chatId, requestId);
    clearPendingDecision(dirname(this.host.metaStore.pathFor(chatId)), requestId);

    // A payload the tool cannot take denies the call and says why; it is never downgraded to a plain approval.
    let updatedInput: Record<string, unknown> | undefined;
    let editError: PermissionEditInvalidError | undefined;
    if (ans.decision === 'approve_with_edits' && typeof ans.editedNewString === 'string') {
      const original =
        req.ev.request.args && typeof req.ev.request.args === 'object'
          ? (req.ev.request.args as Record<string, unknown>)
          : {};
      try {
        updatedInput = updatedInputForPermissionEdit(tool, original, ans.editedNewString);
      } catch (err) {
        if (!(err instanceof PermissionEditInvalidError)) throw err;
        editError = err;
      }
    }
    const decision: PermissionDecision = editError ? 'deny' : ans.decision;
    const approve = decision !== 'deny';
    const denyMessage = ans.denyMessage ?? defaultDenyMessage(tool, ans.decision, ans.userReason);
    this.host.events.record(
      chatId,
      {
        k: 'permission.decision',
        requestId,
        decision,
        by: ans.by ?? 'user',
        ...(updatedInput !== undefined ? { editedInput: updatedInput } : {}),
      },
      { sync: true },
    );
    req.gate?.({
      approve,
      ...(decision === 'approve_with_session_allow' ? { sessionAllow: true } : {}),
      ...(updatedInput !== undefined ? { updatedInput } : {}),
      ...(denyMessage !== undefined ? { denyMessage } : {}),
    });
    if (editError) {
      this.host.logger.error(
        { chatId, requestId, tool },
        `permission_response rejected: ${editError.message}`,
      );
      this.host.events.emit({
        type: 'chat.error',
        chatId,
        error: { code: 'invalid_frame', message: editError.message },
        seq: this.host.events.nextSeq(chatId),
      });
    }
    // The surface that did not send this answer (a second tab, the voice path)
    // learns the outcome, and what was picked, from the echo.
    const answers = updatedInput?.['answers'];
    this.host.events.emit({
      type: 'chat.permission_response',
      chatId,
      requestId,
      approve,
      decision,
      ...(answers !== undefined ? { answers: answers as Record<string, string> } : {}),
      ...(ans.by === 'expiry' ? { by: 'expiry' as const } : {}),
    });
    this.host.chatState.setActivity(
      chatId,
      this.host.turnControl.isRunning(chatId) ? 'running' : 'idle',
    );
    this.host.emitState(chatId);
    if (ans.by === 'expiry') this.afterPrompt(chatId);
    // Deferred: a person's answer is followed by the activity that settles the chat.
    else if (ans.by === undefined) setImmediate(() => this.afterPrompt(chatId));
  }

  /** Remember a settled answer so a redelivery of it is told the same outcome. */
  noteEcho(event: WireEvent): void {
    if (event.type !== 'chat.permission_response' || !event.chatId) return;
    this.echoes.delete(event.requestId);
    this.echoes.set(event.requestId, event);
    if (this.echoes.size > SETTLED_ECHO_CAP) {
      this.echoes.delete(this.echoes.keys().next().value!);
    }
  }

  /** The user is typing into the open question card: give it a fresh window. */
  noteQuestionActivity(chatId: string): void {
    this.refreshQuestion(chatId);
  }

  /**
   * A surface named which chat it has open. Each edge that touches a chat
   * restarts its pending question's clock; a repeat is not an edge.
   */
  noteFocus(surfaceId: string, chatId: string | null): void {
    const previous = this.surfaceFocus.get(surfaceId) ?? null;
    this.surfaceFocus.set(surfaceId, chatId);
    if (previous === chatId) return;
    if (previous !== null) this.refreshQuestion(previous);
    if (chatId !== null) this.refreshQuestion(chatId);
  }

  private isFocused(chatId: string): boolean {
    for (const focused of this.surfaceFocus.values()) if (focused === chatId) return true;
    return false;
  }

  /** (Re)start a request's clock; a paused clock (someone is looking at the chat) holds at a full window. */
  private arm(requestId: string, windowMs: number, paused: boolean): void {
    this.timers.clear(requestId);
    if (paused) return;
    this.timers.set(requestId, windowMs, () => {
      const req = this.requests.get(requestId);
      if (!req) return;
      this.host.logger.warn(
        { chatId: req.ev.chatId, requestId, tool: req.ev.request.tool },
        'permission request expired unanswered',
      );
      this.respond({
        requestId,
        decision: 'deny',
        ...(req.expiredMessage !== undefined ? { denyMessage: req.expiredMessage } : {}),
        by: 'expiry',
      });
    });
  }

  /** A fresh full window for the chat's pending question, at the window it was asked with. */
  private refreshQuestion(chatId: string): void {
    const found = [...this.requests.entries()].find(
      ([, r]) => r.ev.chatId === chatId && r.ev.request.tool === ASK_USER_QUESTION,
    );
    if (!found) return;
    const [requestId, req] = found;
    const old = req.ev.expiry;
    if (old === undefined) return;
    const paused = this.isFocused(chatId);
    const expiry = {
      at: this.host.now() + old.windowMs,
      windowMs: old.windowMs,
      ...(paused ? { paused: true as const } : {}),
    };
    // Kept as the pending request so a replay carries the deadline announced here.
    req.ev = { ...req.ev, expiry };
    this.arm(requestId, old.windowMs, paused);
    this.host.events.emit({
      type: 'chat.permission_expiry_update',
      chatId,
      requestId,
      expiry,
      seq: this.host.events.nextSeq(chatId),
    });
  }

  /** The turn control asks for a request to be settled as a deny, saying which happening it was. */
  private release(chatId: string, requestId: string, cause: ReleaseCause): void {
    this.host.logger.info(
      { chatId, requestId, cause },
      cause === 'message'
        ? 'cancelling a pending question: the user sent a message instead'
        : 'cancelling an outstanding permission request: the turn ended',
    );
    this.respond({
      requestId,
      decision: 'deny',
      denyMessage: cause === 'message' ? QUESTION_SUPERSEDED_MESSAGE : PERMISSION_STOPPED_MESSAGE,
      by: 'cancelled',
    });
  }

  private afterPrompt(chatId: string): void {
    if (!this.hasPending(chatId)) this.host.promptEnded(chatId);
  }

  /** The surface resolved its card on tap and waits for an echo: repeat the outcome, or say nothing took the answer. */
  private redeliver(ans: PermissionAnswer): void {
    const settled = this.echoes.get(ans.requestId);
    this.host.logger.warn(
      { requestId: ans.requestId, decision: ans.decision },
      'permission answer arrived after the request was already settled',
    );
    if (settled) {
      this.host.events.emit(settled);
    } else if (ans.chatId) {
      this.host.events.emit({
        type: 'chat.permission_response',
        chatId: ans.chatId,
        requestId: ans.requestId,
        approve: false,
        decision: 'deny',
      });
    }
  }
}
