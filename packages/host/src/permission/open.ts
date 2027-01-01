import type { ChatPermissionRequestEvent, SensitiveCard } from '@patch/wire';
import type { AccessCard, LevelOffer } from '@patch/wire/access';
import { chatDirOf } from '../meta.js';
import type { ReleaseCause } from '../turnControl.js';
import { prompts } from '../promptStore.js';
import { computeEditInfo } from '../chat/permissionEdits.js';
import { ASK_USER_QUESTION, answerWindow } from '../chat/permissionPolicy.js';
import { accessOf } from './access.js';
import { ChatLevels } from './levels.js';
import { decide, type PermissionAnswer } from './answer.js';
import { readOpenRequests, type PermissionResult, type Run } from './kept.js';
import type { LateRuns } from './late.js';
import { QuestionClock } from './question.js';
import { asArgs, Requests, type PermissionsHost, type Request } from './requests.js';
import { askTool, type ToolAsk } from './tool.js';

export type { PermissionAnswer, PermissionResult, PermissionsHost, Request };

/** What raises a request: who asked and what the person is shown. */
export interface Raise {
  requestId: string;
  tool: string;
  args: unknown;
  description?: string | undefined;
  /** `description` is the agent's own words. */
  agentWords?: true;
  /** `args.changes` is the change to files the agent's program reported. */
  fileChanges?: true;
  sensitive?: SensitiveCard;
  /** What a Patch request is asked as, for a surface that draws requests by group and level. */
  levels?: LevelOffer[];
  callId?: string;
  run?: Run;
  /** The card to draw, when it is not one of an agent's tools. */
  access?: AccessCard;
  /** Asked of the person and of no call: a message answers it, and a restart does not keep it. */
  transient?: true;
}

/**
 * Every approval and question a chat has put to the user and not had answered: one record per request, what
 * waits on it, and the clock of a question. An agent's tool waits in its call; a request of Patch's own waits
 * in the call that made it, or is run by the host once it is allowed, so it is never lost with the call.
 * A restart puts the same requests back (spec/02 § Host restarts).
 */
export class ChatPermissions extends Requests {
  /** What waits on each request: the call that asked, and any identical ones the server gave the same id. */
  private readonly calls = new Map<string, Array<(result: PermissionResult) => void>>();
  private readonly clock: QuestionClock;
  private late: LateRuns | undefined;
  /** What a chat may do without asking, as far as a person let it. */
  readonly levels: ChatLevels;

  constructor(host: PermissionsHost) {
    super(host);
    this.levels = new ChatLevels(host);
    this.clock = new QuestionClock({
      host,
      requests: () => this.requests.values(),
      expire: (requestId) => this.expire(requestId),
    });
  }

  /** What runs an allowed request its call has left. */
  setLate(late: LateRuns): void {
    this.late = late;
  }

  /** Put back what the last host had open on a chat being loaded, before anyone is told what the chat waits on. */
  restore(chatId: string): void {
    for (const held of readOpenRequests(chatDirOf(this.host.metaStore, chatId))) {
      const request: Request = { ...held, ...this.editOf(held.ev) };
      // Only a question has a window. A request kept by a host that gave every request one does not.
      if (held.ev.request.tool !== ASK_USER_QUESTION) delete request.ev.expiry;
      this.requests.set(held.ev.requestId, request);
      if (held.running) this.ended(request);
      else if (held.answer) this.settle(request, held.answer);
      else this.hold(request);
    }
  }

  /** Start the clock of what `restore` put back: a question has a fresh window. */
  resume(chatId: string): void {
    this.persist(chatId);
    this.clock.refresh(chatId);
  }

  /**
   * The agent process of a branch is gone, in a crash or because the last host did not outlive it: its calls
   * will not ask again, so what only it could run is over. A request of Patch's own waits on, for the host runs it.
   */
  processGone(chatId: string, branchId: string): void {
    for (const r of [...this.requests.values()]) {
      if (r.ev.chatId !== chatId || r.ev.branchId !== branchId || r.callId === undefined) continue;
      if (r.answer) this.collect(r);
      else
        this.respond({
          requestId: r.ev.requestId,
          decision: 'deny',
          by: 'cancelled',
          cause: 'ended',
        });
    }
  }

  dispose(): void {
    this.clock.dispose();
  }

  /** The agent's own question: how long it waits (`QuestionClock.set`). */
  setQuestionExpiry(next: { enabled?: boolean; seconds?: number }): void {
    this.clock.set(next);
  }

  questionExpirySetting(): { enabled: boolean; seconds: number } {
    return this.clock.current();
  }

  /** The SDK's `canUseTool`: resolves when the user (or a clock, or the turn ending) answers. */
  request(
    chatId: string,
    tool: string,
    args: Record<string, unknown>,
    description: string | undefined,
    branchId?: string,
    decisionReason?: string,
    ask?: ToolAsk,
  ): Promise<PermissionResult> {
    return askTool(this, this.host, chatId, tool, args, description, branchId, decisionReason, ask);
  }

  /**
   * A call asking again for the request the last host kept for it: its answer if it has one, else it waits on
   * it. An agent's process repeats its own id for the call; a call of a Patch tool has none, and is the same
   * when it is for the same tool.
   */
  reAsk(
    chatId: string,
    tool: string,
    callId: string | undefined,
    branchId: string = this.host.events.branchIdFor(chatId),
  ): Promise<PermissionResult> | undefined {
    const again = [...this.requests.values()].find(
      (r) =>
        !this.calls.has(r.ev.requestId) &&
        r.ev.chatId === chatId &&
        r.ev.branchId === branchId &&
        r.ev.request.tool === tool &&
        r.ev.request.sensitive === undefined &&
        r.callId === callId,
    );
    if (!again) return undefined;
    if (again.answer) {
      this.collect(again);
      return Promise.resolve(again.answer);
    }
    return this.wait(again.ev.requestId);
  }

  /** The answer to a request an agent's call asked of the last host has been had, or never will be. */
  private collect({ ev }: Request): void {
    this.requests.delete(ev.requestId);
    this.persist(ev.chatId);
  }

  private join(requestId: string, resolve: (result: PermissionResult) => void): void {
    this.calls.set(requestId, [...(this.calls.get(requestId) ?? []), resolve]);
  }

  private drop(requestId: string, resolve: (result: PermissionResult) => void): void {
    const rest = (this.calls.get(requestId) ?? []).filter((r) => r !== resolve);
    if (rest.length > 0) this.calls.set(requestId, rest);
    else this.calls.delete(requestId);
  }

  private wait(requestId: string): Promise<PermissionResult> {
    return new Promise((resolve) => this.join(requestId, resolve));
  }

  /**
   * Put a request of Patch's own the server asks about to the person, whatever the chat's mode. The server
   * gives identical requests one id, so they share a card. A subagent's is shown on the chat above it that the
   * person has open, however many subagents are between. Undefined once the caller has `left`: the card stays
   * for the person to answer, and the host runs the request then if it has the means (`run`).
   */
  ask(
    chatId: string,
    approvalId: string,
    raise: Omit<Raise, 'requestId' | 'args' | 'tool'> & { card: SensitiveCard },
    left?: AbortSignal,
  ): Promise<PermissionResult | undefined> {
    if (!this.requests.has(approvalId)) {
      let shownOn = chatId;
      let above: string | undefined;
      while ((above = this.host.chatState.get(shownOn)?.subagent?.parentChatId)) shownOn = above;
      const { card, ...rest } = raise;
      this.raise(
        shownOn,
        { ...rest, requestId: approvalId, tool: card.title, args: {}, sensitive: card },
        undefined,
        chatId,
      );
    }
    return new Promise((resolve) => {
      this.join(approvalId, resolve);
      const leave = (): void => {
        this.drop(approvalId, resolve);
        // With nothing to run it by and nothing else waiting, nothing is left to allow.
        if (
          this.requests.has(approvalId) &&
          this.requests.get(approvalId)?.run === undefined &&
          !this.calls.has(approvalId)
        ) {
          this.respond({
            requestId: approvalId,
            decision: 'deny',
            by: 'cancelled',
            cause: 'ended',
          });
        }
        resolve(undefined);
      };
      if (left?.aborted) leave();
      else left?.addEventListener('abort', leave, { once: true });
    });
  }

  /** Announce a request on `chatId` and hold it until it is answered. */
  raise(
    chatId: string,
    perm: Raise,
    branchId?: string,
    heldBy: string = chatId,
  ): Promise<PermissionResult> {
    const { requestId, tool } = perm;
    const since = this.host.now();
    const edit = computeEditInfo(tool, asArgs(perm.args));
    const window = answerWindow(tool, this.clock.current());
    const resolvedBranch = branchId ?? this.host.events.branchIdFor(chatId);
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
        ...(perm.levels !== undefined ? { levels: perm.levels } : {}),
      },
      seq: this.host.events.nextSeq(chatId),
      ...(window
        ? { expiry: { at: this.host.now() + window.timeoutMs, windowMs: window.timeoutMs } }
        : {}),
      branchId: resolvedBranch,
    };
    const access = perm.access
      ? { access: perm.access }
      : perm.sensitive === undefined
        ? accessOf(tool, {
            restricted: this.host.permissionMode.restrictedNow(chatId),
            hostId: this.host.opts.hostId,
          })
        : undefined;
    if (access) Object.assign(ev.request, access);
    if (perm.transient) this.transient.add(requestId);
    const waiting = perm.sensitive === undefined ? this.wait(requestId) : undefined;
    this.hold({
      ev,
      since,
      ...this.editOf(ev),
      heldBy,
      ...(perm.callId !== undefined ? { callId: perm.callId } : {}),
      ...(perm.run !== undefined ? { run: perm.run } : {}),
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
    } else if (window) {
      this.clock.arm(requestId, window.timeoutMs, false);
      if (question && this.clock.isFocused(chatId)) this.clock.refresh(chatId);
    }
    return waiting ?? Promise.resolve({ approve: false, by: 'cancelled' });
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
      ...(question || this.transient.has(requestId) ? { message: 'answers' as const } : {}),
      ...(isActive || branchId === undefined ? {} : { branchId }),
      release: (cause) => this.release(heldBy, requestId, cause),
    });
    // A side branch's request raises the chat's aggregate status only.
    if (isActive) this.host.chatState.setActivity(chatId, 'awaiting-permission');
  }

  /** Dev/test seam: raise a request exactly as a real one is, with nothing waiting on it. */
  inject(chatId: string, tool: string, description: string): string | undefined {
    if (!this.host.chatState.has(chatId)) {
      this.host.logger.warn({ chatId }, 'injected permission request: unknown chatId');
      return undefined;
    }
    const requestId = `diag-perm-${this.host.now()}-${Math.random().toString(36).slice(2, 8)}`;
    void this.raise(chatId, { requestId, tool, args: {}, description });
    return requestId;
  }

  /** The surface (or the voice path, a clock, the turn control) answered `requestId`. */
  respond(ans: PermissionAnswer): void {
    const held = this.requests.get(ans.requestId);
    const req = held?.answer === undefined ? held : undefined;
    this.host.logger.info(
      { requestId: ans.requestId, decision: ans.decision, by: ans.by ?? 'user', held: !!req },
      'permission answer received',
    );
    if (!req) {
      // Nothing is held for it (a restart, or it was settled some other way): say so, so the card stops waiting.
      if (!held && ans.chatId) {
        this.host.events.emit({
          type: 'chat.permission_response',
          chatId: ans.chatId,
          requestId: ans.requestId,
          approve: false,
          decision: 'deny',
          at: this.host.now(),
          withdrawn: true,
          cause: 'ended',
        });
      }
      return;
    }
    const { chatId, requestId } = req.ev;
    const tool = req.ev.request.tool;
    if (req.ev.request.sensitive !== undefined && ans.decision !== 'deny' && !ans.fromApp) {
      throw new Error(`"${tool}" on chat ${chatId} is approved only by the person in an app`);
    }
    this.clock.clear(requestId);
    this.transient.delete(requestId);
    this.host.turnControl.unregister(req.heldBy, requestId);

    const { decision, result, updatedInput, editError } = decide(req.ev, ans);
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
    if (ans.level !== undefined && result.approve) req.level = ans.level;
    // All agents on this computer is the computer's own mode, which the screen gate sets on a session allow.
    if (ans.level === 'all-agents' && result.approve && req.ev.request.access?.group === 'screen') {
      result.sessionAllow = true;
    }
    if (ans.level === 'chat' && result.approve && req.ev.request.access)
      this.levels.grant(req.heldBy, tool, requestId);
    this.settle(req, result);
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
      approve: result.approve,
      decision,
      at: this.host.now(),
      ...(answers !== undefined ? { answers: answers as Record<string, string> } : {}),
      ...(ans.level !== undefined && result.approve ? { level: ans.level } : {}),
      ...(ans.by === 'expiry' ? { by: 'expiry' as const } : {}),
      ...(ans.by === 'cancelled'
        ? { withdrawn: true as const, ...(ans.cause ? { cause: ans.cause } : {}) }
        : {}),
    });
    // Running is read off the live session, never stored.
    this.host.chatState.setActivity(chatId, 'idle');
    this.host.emitState(chatId);
  }

  /**
   * Hand the answer to what waits on it. With nothing waiting, a request of Patch's own is run by the host
   * (or its denial told) and an agent's tool keeps the answer for the call that asks again.
   */
  private settle(req: Request, answer: PermissionResult): void {
    const { requestId, chatId } = req.ev;
    const waiting = this.calls.get(requestId);
    if (waiting?.length && req.run !== undefined && this.lapsed(req)) {
      // The process that asked has a credential that will not see its turn out: its call is taken as gone, the
      // process ended, and the host runs the request, so that what the agent is told starts a turn on a fresh one.
      this.requests.set(requestId, { ...req, answer });
      this.persist(chatId);
      const { heldBy } = req;
      void this.host.sessionTurns
        .endProcess(heldBy, this.branchOf(req), 'token')
        .then(() => this.settleLate(req, answer))
        .catch((err: unknown) => {
          this.host.logger.error({ chatId, requestId, err }, 'the request could not be run late');
        });
      return;
    }
    this.calls.delete(requestId);
    if (waiting?.length) {
      this.requests.delete(requestId);
      this.persist(chatId);
      for (const resolve of waiting) resolve(answer);
    } else if (req.ev.request.sensitive !== undefined) {
      this.requests.set(requestId, { ...req, answer });
      this.persist(chatId);
      this.settleLate(req, answer);
    } else if (answer.by === 'cancelled') {
      this.requests.delete(requestId);
      this.persist(chatId);
    } else {
      this.requests.set(requestId, { ...req, answer });
      this.persist(chatId);
    }
  }

  private branchOf(req: Request): string {
    return (
      (req.heldBy === req.ev.chatId ? req.ev.branchId : undefined) ??
      this.host.events.branchIdFor(req.heldBy)
    );
  }

  private lapsed(req: Request): boolean {
    return this.host.sessionTurns.credentialLapsed(req.heldBy, this.branchOf(req));
  }

  /** The host runs what its call left, once. A crash between the marks is found by `restore`. */
  private settleLate(req: Request, answer: PermissionResult): void {
    const { chatId, requestId } = req.ev;
    const done = (): void => {
      this.requests.delete(requestId);
      this.persist(chatId);
    };
    void this.late!.settle(req, answer, {
      started: () => {
        this.requests.set(requestId, { ...req, answer, running: true });
        this.persist(chatId);
      },
      finished: done,
    }).catch((err: unknown) => {
      this.host.logger.error(
        { chatId, requestId, err },
        'the request the call left could not be settled',
      );
      done();
    });
  }

  /** A restart found this request under way: it may have run, and is not run again. */
  private ended(req: Request): void {
    this.late!.ended(req, () => {
      this.requests.delete(req.ev.requestId);
      this.persist(req.ev.chatId);
    });
  }

  noteQuestionActivity(chatId: string): void {
    this.clock.noteActivity(chatId);
  }

  noteFocus(surfaceId: string, chatId: string | null): void {
    this.clock.noteFocus(surfaceId, chatId);
  }

  /** A question's window ran out. */
  private expire(requestId: string): void {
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
  }

  /** The turn control asks for a request to be settled as a deny, saying which happening it was. */
  private release(chatId: string, requestId: string, cause: ReleaseCause): void {
    this.host.logger.info(
      { chatId, requestId, cause },
      'releasing a request the turn was parked on',
    );
    this.respond({
      requestId,
      decision: 'deny',
      denyMessage:
        cause === 'message'
          ? prompts.text('denial.question-superseded')
          : prompts.text('denial.permission-stopped'),
      by: 'cancelled',
      ...(cause === 'message' ? {} : { cause: 'stopped' as const }),
    });
  }
}
