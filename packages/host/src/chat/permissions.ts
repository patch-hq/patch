import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type {
  ChatPermissionRequestEvent,
  PermissionDecisionBy,
  SensitiveCard,
  WireEvent,
} from '@patch/wire';
import {
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  QUESTION_EXPIRY_SECONDS_MAX,
  QUESTION_EXPIRY_SECONDS_MIN,
} from '@patch/wire';
import { clearPendingDecision, persistPendingDecision } from '../pendingDecisions.js';
import type { ReleaseCause } from '../turnControl.js';
import type { ChatPart } from './context.js';
import { KeyedTimers } from './keyedTimers.js';
import { prompts } from '../promptStore.js';
import {
  PermissionEditInvalidError,
  computeEditInfo,
  resolveAbsForChat,
  updatedInputForPermissionEdit,
} from './permissionEdits.js';
import {
  ASK_USER_QUESTION,
  answerWindow,
  defaultDenyMessage,
  refusal,
  type PermissionDecision,
  type QuestionExpirySetting,
} from './permissionPolicy.js';

/** How many settled answers are remembered, to repeat the outcome to a surface that redelivers one. */
const SETTLED_ECHO_CAP = 200;

export type PermissionsHost = ChatPart<
  'turnControl' | 'permissionMode' | 'turnOrigins' | 'lifecycle' | 'snooze' | 'sessionTurns'
>;

export interface PermissionResult {
  approve: boolean;
  updatedInput?: Record<string, unknown>;
  denyMessage?: string;
  /** Who settled it: the person, the clock, or the turn ending. */
  by: PermissionDecisionBy;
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
  /** It came from the person in an app, the only thing that approves a sensitive action. */
  fromApp?: true;
}

interface Request {
  ev: ChatPermissionRequestEvent;
  /** ms epoch when it was asked. */
  since: number;
  /** Absolute path of the file an edit request would change, for the file browser's dirty marker. */
  editPath?: string;
  /** Everything waiting on the answer; empty for a request nothing waits on (dev mock, injected). */
  gates: Array<(result: PermissionResult) => void>;
  /** The chat whose turn waits on it: a subagent's request is shown on its parent. */
  heldBy: string;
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
  };

  constructor(private readonly host: PermissionsHost) {}

  dispose(): void {
    this.timers.dispose();
  }

  /** Throws on a window outside the wire's bounds: a clamp would leave Settings showing a number the host is not running. */
  setQuestionExpiry(next: { enabled?: boolean; seconds?: number }): void {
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

  /** When each request outstanding on `chatId` was asked. */
  pendingSince(chatId: string): number[] {
    return [...this.requests.values()].filter((r) => r.ev.chatId === chatId).map((r) => r.since);
  }

  /**
   * Whether a card waits, in any chat, that input to this computer's screen could answer in the person's
   * place: a sensitive action's, or any at all when outside content is behind the input.
   */
  heldFromScreen(restricted: boolean): boolean {
    return [...this.requests.values()].some(
      ({ ev }) => restricted || ev.request.sensitive !== undefined,
    );
  }

  /**
   * The approvals outstanding on `chatId` that a spoken yes or no may answer, oldest first: not a question,
   * which neither answers, nor a sensitive action, which only the person in an app does.
   */
  approvalsFor(chatId: string): ChatPermissionRequestEvent[] {
    return this.requestsFor(chatId).filter(
      ({ request }) => request.tool !== ASK_USER_QUESTION && request.sensitive === undefined,
    );
  }

  /** The most recent request outstanding on `chatId`. */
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
    { agentWords, fileChanges }: { agentWords?: true; fileChanges?: true } = {},
  ): Promise<PermissionResult> {
    const mode = this.host.permissionMode.running(chatId, branchId);
    const refused = refusal({
      tool,
      mode,
      subagent: this.host.chatState.get(chatId)?.subagent !== undefined,
      attended: this.host.turnOrigins.isAttended(chatId),
      ...(decisionReason !== undefined ? { decisionReason } : {}),
    });
    if (refused) {
      this.host.logger.warn({ chatId, tool }, refused.log);
      return Promise.resolve({ approve: false, denyMessage: refused.message, by: 'cancelled' });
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
        {
          requestId: randomUUID(),
          tool,
          args,
          description: shown,
          ...(agentWords ? { agentWords } : {}),
          ...(fileChanges ? { fileChanges } : {}),
        },
        branchId,
        gate,
      );
    });
  }

  /**
   * Put a sensitive action the server asks about to the person, whatever the chat's mode. The server gives
   * identical requests one id, so they share a card and each has its answer. A subagent's is shown on the
   * chat above it that the person has open, however many subagents are between.
   */
  ask(chatId: string, approvalId: string, card: SensitiveCard): Promise<PermissionResult> {
    return new Promise((gate) => {
      const open = this.requests.get(approvalId);
      if (open) {
        open.gates.push(gate);
        return;
      }
      let shownOn = chatId;
      let above: string | undefined;
      while ((above = this.host.chatState.get(shownOn)?.subagent?.parentChatId)) shownOn = above;
      this.raise(
        shownOn,
        { requestId: approvalId, tool: card.title, args: {}, sensitive: card },
        undefined,
        gate,
        chatId,
      );
    });
  }

  /** Announce a request on `chatId` and hold it until it is answered. */
  raise(
    chatId: string,
    perm: {
      requestId: string;
      tool: string;
      args: unknown;
      description?: string | undefined;
      /** `description` is the agent's own words. */
      agentWords?: true;
      /** `args.changes` is the change to files the agent's program reported. */
      fileChanges?: true;
      sensitive?: SensitiveCard;
    },
    branchId?: string,
    gate?: (result: PermissionResult) => void,
    heldBy: string = chatId,
  ): void {
    const { requestId, tool } = perm;
    const since = this.host.now();
    persistPendingDecision(dirname(this.host.metaStore.pathFor(chatId)), {
      requestId,
      tool,
      args:
        perm.args && typeof perm.args === 'object' ? (perm.args as Record<string, unknown>) : {},
      ...(perm.description !== undefined ? { description: perm.description } : {}),
      createdAt: since,
    });
    const edit = computeEditInfo(
      tool,
      perm.args && typeof perm.args === 'object' ? (perm.args as Record<string, unknown>) : {},
    );
    const window = answerWindow(tool, this.questionExpiry);
    const activeBranchId = this.host.events.branchIdFor(chatId);
    const resolvedBranch = branchId ?? activeBranchId;
    const isActive = resolvedBranch === activeBranchId;
    const ev: ChatPermissionRequestEvent = {
      type: 'chat.permission_request',
      chatId,
      requestId,
      request: {
        tool,
        args: perm.args,
        ...(perm.description !== undefined ? { description: perm.description } : {}),
        ...(perm.agentWords ? { agentWords: true as const } : {}),
        ...(perm.fileChanges ? { fileChanges: true as const } : {}),
        ...(edit ? { proposedDiff: edit.proposedDiff } : {}),
        ...(perm.sensitive !== undefined ? { sensitive: perm.sensitive } : {}),
      },
      seq: this.host.events.nextSeq(chatId),
      ...(window
        ? { expiry: { at: this.host.now() + window.timeoutMs, windowMs: window.timeoutMs } }
        : {}),
      branchId: resolvedBranch,
    };
    this.requests.set(requestId, {
      ev,
      since,
      ...(edit
        ? {
            editPath: resolveAbsForChat(
              this.host.chatState.get(chatId)?.folder ?? '',
              edit.filePath,
            ),
          }
        : {}),
      gates: gate ? [gate] : [],
      heldBy,
      ...(window ? { expiredMessage: window.denyMessage } : {}),
    });
    const question = tool === ASK_USER_QUESTION;
    this.host.turnControl.register(heldBy, {
      id: requestId,
      kind: question ? 'question' : 'permission',
      since,
      outlivesTurn: true,
      // A message answers a question; an approval is a turn paused on purpose.
      ...(question ? { message: 'answers' as const } : {}),
      ...(isActive ? {} : { branchId: resolvedBranch }),
      release: (cause) => this.release(heldBy, requestId, cause),
    });
    this.host.events.emit(ev);
    // A side branch's request raises the chat's aggregate status only.
    if (isActive) this.host.chatState.setActivity(chatId, 'awaiting-permission');
    this.host.lifecycle.unarchiveForNotify(chatId);
    this.host.emitState(chatId);
    // A message the agent was handed before it asked is the answer: it cannot be read while the question stands.
    if (question && this.host.sessionTurns.personWaits(chatId, resolvedBranch)) {
      this.host.turnControl.releaseForMessage(chatId);
      return;
    }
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
    if (req.ev.request.sensitive !== undefined && ans.decision !== 'deny' && !ans.fromApp) {
      throw new Error(`"${tool}" on chat ${chatId} is approved only by the person in an app`);
    }
    this.requests.delete(requestId);
    this.timers.clear(requestId);
    this.host.turnControl.unregister(req.heldBy, requestId);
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
    const result: PermissionResult = {
      approve,
      by: ans.by ?? 'user',
      ...(decision === 'approve_with_session_allow' ? { sessionAllow: true } : {}),
      ...(updatedInput !== undefined ? { updatedInput } : {}),
      ...(denyMessage !== undefined ? { denyMessage } : {}),
    };
    for (const gate of req.gates) gate(result);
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
      ...(ans.by === 'cancelled' ? { withdrawn: true as const } : {}),
    });
    // Running is read off the live session, never stored.
    this.host.chatState.setActivity(chatId, 'idle');
    this.host.emitState(chatId);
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
      denyMessage:
        cause === 'message'
          ? prompts.text('denial.question-superseded')
          : prompts.text('denial.permission-stopped'),
      by: 'cancelled',
    });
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
