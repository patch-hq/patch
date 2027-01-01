import { randomUUID } from 'node:crypto';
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
import { chatDirOf } from '../meta.js';
import {
  readOpenRequests,
  writeOpenRequests,
  type OpenRequest,
  type PermissionResult,
} from '../openRequests.js';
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
  | 'turnControl'
  | 'permissionMode'
  | 'turnOrigins'
  | 'lifecycle'
  | 'snooze'
  | 'sessionTurns'
  | 'liveChats'
>;

export type { PermissionResult };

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

interface Request extends OpenRequest {
  /** Absolute path of the file an edit request would change, for the file browser's dirty marker. */
  editPath?: string;
  /** Everything waiting on the answer. None on a request a restart put back, until its call asks again. */
  gates: Array<(result: PermissionResult) => void>;
  /** An agent's call asked it, so its answer is owed to somebody. Not so for one injected or mocked. */
  asked: boolean;
}

/** A request settled with no call left to have the answer, and the chat that asked. */
export interface Unheard {
  chatId: string;
  requestId: string;
  /** What was asked, in the words the person saw. */
  action: string;
  sensitive: boolean;
}

/**
 * Every approval and question a chat has put to the user and not had answered:
 * one record per request, the gate that holds the SDK on it, and the clock that
 * expires it. A request is announced only after its gate and durable record
 * exist, so a responder that answers at once always finds something to resolve.
 * A restart puts the same requests back (spec/02 § Host restarts).
 */
export class ChatPermissions {
  private readonly requests = new Map<string, Request>();
  /** Answered with no call waiting, by request id: the call collects it when it asks again. */
  private readonly uncollected = new Map<string, Request & { answer: PermissionResult }>();
  private readonly echoes = new Map<string, WireEvent>();
  private readonly surfaceFocus = new Map<string, string | null>();
  private readonly timers = new KeyedTimers();
  private questionExpiry: QuestionExpirySetting = {
    enabled: true,
    seconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
  };

  private unheard: ((request: Unheard, answer: PermissionResult) => void) | undefined;

  constructor(private readonly host: PermissionsHost) {}

  /** Who is told of an answer no call is left to have. */
  onUnheard(listener: (request: Unheard, answer: PermissionResult) => void): void {
    this.unheard = listener;
  }

  /** Put back what the last host had open on a chat being loaded, before anyone is told what the chat waits on. */
  restore(chatId: string): void {
    for (const held of readOpenRequests(chatDirOf(this.host.metaStore, chatId))) {
      const request = { ...held, ...this.editOf(held.ev), gates: [], asked: true };
      if (held.answer) this.uncollected.set(held.ev.requestId, { ...request, answer: held.answer });
      else this.hold(request);
    }
  }

  /** Start the clocks of what `restore` put back: a question has a fresh window, an approval what was left of its hour. */
  resume(chatId: string): void {
    this.persist(chatId);
    this.refreshQuestion(chatId);
    for (const { ev } of this.openOn(chatId)) {
      if (ev.request.tool === ASK_USER_QUESTION || !ev.expiry) continue;
      this.arm(ev.requestId, ev.expiry.at - this.host.now(), false);
    }
  }

  /** The agent process of a branch did not outlive the last host, so none of its calls will ask again. */
  processGone(chatId: string, branchId: string): void {
    const its = (r: Request): boolean =>
      r.ev.chatId === chatId && r.ev.branchId === branchId && r.callId !== undefined;
    for (const r of [...this.requests.values()]) {
      if (its(r) && r.gates.length === 0) {
        this.respond({ requestId: r.ev.requestId, decision: 'deny', by: 'cancelled' });
      }
    }
    for (const r of [...this.uncollected.values()]) if (its(r)) this.collect(r);
  }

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
    return this.openOn(chatId).map((r) => r.ev);
  }

  /** Every request outstanding on this host, for a server that holds approvals only while it runs. */
  snapshot(): ChatPermissionRequestEvent[] {
    return [...this.requests.values()].map((r) => r.ev);
  }

  private openOn(chatId: string): Request[] {
    return [...this.requests.values()].filter((r) => r.ev.chatId === chatId);
  }

  hasPending(chatId: string): boolean {
    return this.requestsFor(chatId).length > 0;
  }

  /** When each request outstanding on `chatId` was asked. */
  pendingSince(chatId: string): number[] {
    return this.openOn(chatId).map((r) => r.since);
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
    {
      agentWords,
      fileChanges,
      callId,
    }: { agentWords?: true; fileChanges?: true; callId?: string } = {},
  ): Promise<PermissionResult> {
    const again = this.askedBefore(chatId, tool, callId, branchId);
    if (again?.answer) {
      this.collect(again);
      return Promise.resolve(again.answer);
    }
    if (again) return new Promise((gate) => again.gates.push(gate));
    const mode = this.host.permissionMode.running(chatId, branchId);
    const refused = refusal({
      tool,
      mode,
      subagent: this.host.chatState.get(chatId)?.subagent !== undefined,
      attended: this.host.turnOrigins.isAttended(chatId),
      ...(decisionReason !== undefined ? { decisionReason } : {}),
    });
    if (refused) {
      this.host.logger.warn({ chatId, tool, decisionReason }, refused.log);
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
          ...(callId !== undefined ? { callId } : {}),
        },
        branchId,
        gate,
      );
    });
  }

  /**
   * The request this call made of the last host, which no call waits on yet. An agent's process repeats its own
   * id for the call; a call of a Patch tool has none, and is the same when it is for the same tool.
   */
  private askedBefore(
    chatId: string,
    tool: string,
    callId: string | undefined,
    branchId: string = this.host.events.branchIdFor(chatId),
  ): Request | undefined {
    return [...this.requests.values(), ...this.uncollected.values()].find(
      (r) =>
        r.asked &&
        r.gates.length === 0 &&
        r.ev.chatId === chatId &&
        r.ev.branchId === branchId &&
        r.ev.request.tool === tool &&
        r.ev.request.sensitive === undefined &&
        r.callId === callId &&
        !this.lapsed(r),
    );
  }

  /** An answer kept for a Patch tool that was not called again within the request's own time. */
  private lapsed({ ev, answer, callId }: Request): boolean {
    return (
      answer !== undefined &&
      callId === undefined &&
      ev.expiry !== undefined &&
      ev.expiry.at <= this.host.now()
    );
  }

  /** An answer kept for a call has been had, or never will be. */
  private collect({ ev }: Request): void {
    this.uncollected.delete(ev.requestId);
    this.persist(ev.chatId);
  }

  private persist(chatId: string): void {
    const kept = [...this.requests.values(), ...this.uncollected.values()]
      .filter((r) => r.asked && r.ev.chatId === chatId && !this.lapsed(r))
      .map(({ editPath: _path, gates: _gates, asked: _asked, ...open }): OpenRequest => open);
    if (kept.length > 0) this.host.liveChats.add(chatId);
    writeOpenRequests(chatDirOf(this.host.metaStore, chatId), kept);
  }

  /**
   * Put a sensitive action the server asks about to the person, whatever the chat's mode. The server gives
   * identical requests one id, so they share a card and each has its answer. A subagent's is shown on the
   * chat above it that the person has open, however many subagents are between. Undefined once the caller has
   * `left`: the card stays for the person to answer, with no time limit if there was nobody to hold up.
   */
  ask(
    chatId: string,
    approvalId: string,
    card: SensitiveCard,
    left?: AbortSignal,
  ): Promise<PermissionResult | undefined> {
    return new Promise((gate) => {
      const open = this.requests.get(approvalId);
      if (open) open.gates.push(gate);
      else {
        let shownOn = chatId;
        let above: string | undefined;
        while ((above = this.host.chatState.get(shownOn)?.subagent?.parentChatId)) shownOn = above;
        this.raise(
          shownOn,
          {
            requestId: approvalId,
            tool: card.title,
            args: {},
            sensitive: card,
            ...(left?.aborted ? { untilAnswered: true as const } : {}),
          },
          undefined,
          gate,
          chatId,
        );
      }
      const leave = (): void => {
        const held = this.requests.get(approvalId);
        if (held) held.gates = held.gates.filter((g) => g !== gate);
        gate(undefined);
      };
      if (left?.aborted) leave();
      else left?.addEventListener('abort', leave);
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
      callId?: string;
      /** No turn is held on it, so no clock ends it. */
      untilAnswered?: true;
    },
    branchId?: string,
    gate?: (result: PermissionResult) => void,
    heldBy: string = chatId,
  ): void {
    const { requestId, tool } = perm;
    const since = this.host.now();
    const edit = computeEditInfo(tool, asArgs(perm.args));
    const window = perm.untilAnswered ? null : answerWindow(tool, this.questionExpiry);
    const activeBranchId = this.host.events.branchIdFor(chatId);
    const resolvedBranch = branchId ?? activeBranchId;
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
    this.hold({
      ev,
      since,
      ...this.editOf(ev),
      gates: gate ? [gate] : [],
      asked: gate !== undefined,
      heldBy,
      ...(perm.callId !== undefined ? { callId: perm.callId } : {}),
      ...(window ? { expiredMessage: window.denyMessage } : {}),
    });
    this.persist(chatId);
    this.host.events.emit(ev);
    this.host.lifecycle.unarchiveForNotify(chatId);
    this.host.emitState(chatId);
    // A message the agent was handed before it asked is the answer: it cannot be read while the question stands.
    const question = tool === ASK_USER_QUESTION;
    if (question && this.host.sessionTurns.personWaits(chatId, resolvedBranch)) {
      this.host.turnControl.releaseForMessage(chatId);
      return;
    }
    if (window) {
      this.arm(requestId, window.timeoutMs, false);
      if (question && this.isFocused(chatId)) this.refreshQuestion(chatId);
    }
  }

  /** Take a request as open: the chat waits on it, and its turn is parked on it. */
  private hold(request: Request): void {
    const { ev, since, heldBy } = request;
    const { chatId, requestId, branchId } = ev;
    const question = ev.request.tool === ASK_USER_QUESTION;
    const isActive = branchId === this.host.events.branchIdFor(chatId);
    this.requests.set(requestId, request);
    this.host.turnControl.register(heldBy, {
      id: requestId,
      kind: question ? 'question' : 'permission',
      since,
      outlivesTurn: true,
      // A message answers a question; an approval is a turn paused on purpose.
      ...(question ? { message: 'answers' as const } : {}),
      ...(isActive || branchId === undefined ? {} : { branchId }),
      release: (cause) => this.release(heldBy, requestId, cause),
    });
    // A side branch's request raises the chat's aggregate status only.
    if (isActive) this.host.chatState.setActivity(chatId, 'awaiting-permission');
  }

  private editOf({ chatId, request }: ChatPermissionRequestEvent): Pick<Request, 'editPath'> {
    const edit = computeEditInfo(request.tool, asArgs(request.args));
    if (!edit) return {};
    const folder = this.host.chatState.get(chatId)?.folder ?? '';
    return { editPath: resolveAbsForChat(folder, edit.filePath) };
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

    // A payload the tool cannot take denies the call and says why; it is never downgraded to a plain approval.
    let updatedInput: Record<string, unknown> | undefined;
    let editError: PermissionEditInvalidError | undefined;
    if (ans.decision === 'approve_with_edits' && typeof ans.editedNewString === 'string') {
      const original = asArgs(req.ev.request.args);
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
    this.deliver(req, result);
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

  /** Hand the answer to every call waiting on it, or keep it for the call that will ask again and say it came. */
  private deliver(req: Request, answer: PermissionResult): void {
    const { chatId, requestId, request } = req.ev;
    const unheard = req.asked && req.gates.length === 0;
    const sensitive = request.sensitive !== undefined;
    // The server keeps a sensitive action's answer itself.
    if (unheard && !sensitive && answer.by !== 'cancelled') {
      this.uncollected.set(requestId, { ...req, answer });
    }
    this.persist(chatId);
    for (const gate of req.gates) gate(answer);
    if (!unheard || req.callId !== undefined) return;
    const action = (sensitive ? undefined : request.description) ?? request.tool;
    this.unheard?.({ chatId: req.heldBy, requestId, action, sensitive }, answer);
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

const asArgs = (args: unknown): Record<string, unknown> =>
  args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
