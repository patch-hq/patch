// How a request is put to the person: an agent's tool, or a request of Patch's own, announced on its chat and held
// until it is answered.

import type { ChatPermissionRequestEvent } from '@patch/wire';
import type { AccessCard, LevelOffer } from '@patch/wire/access';
import { computeEditInfo } from '../chat/permissionEdits.js';
import { ASK_USER_QUESTION, answerWindow } from '../chat/permissionPolicy.js';
import { accessOf, type Family } from './access.js';
import type { PermissionResult, Run } from './kept.js';
import { ChatLevels } from './levels.js';
import { asArgs, Requests, type PermissionsHost, type Request } from './requests.js';
import { askTool, type ToolAsk } from './tool.js';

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
  /** A request of Patch's own: `access` is its card and `levels` what it can be allowed at. */
  own?: true;
  /** What a Patch request is asked as, for a surface that draws requests by group and level. */
  levels?: LevelOffer[];
  callId?: string;
  /** What a level for this chat grants, when the tool has one. */
  grants?: string;
  /** What a provider says the agent's tool is, where its names are the agent's own. */
  family?: Family;
  run?: Run;
  /** The card to draw, when it is not one of an agent's tools. */
  access?: AccessCard;
  /** Asked of the person and of no call: a message answers it, and a restart ends it. */
  transient?: true;
}

export abstract class Announcing extends Requests {
  /** What a chat may do without asking, as far as a person let it. */
  readonly levels: ChatLevels;

  constructor(host: PermissionsHost) {
    super(host);
    this.levels = new ChatLevels(host);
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
   * Put a request of Patch's own the server asks about to the person, whatever the chat's mode. The server
   * gives identical requests one id, so they share a card. A subagent's is shown on the chat above it that the
   * person has open, however many subagents are between. Undefined once the caller has `left`: the card stays
   * for the person to answer, and the host runs the request then if it has the means (`run`).
   */
  ask(
    chatId: string,
    approvalId: string,
    raise: Omit<Raise, 'requestId' | 'args' | 'tool' | 'own' | 'access'> & { access: AccessCard },
    left?: AbortSignal,
  ): Promise<PermissionResult | undefined> {
    if (!this.requests.has(approvalId)) {
      let shownOn = chatId;
      let above: string | undefined;
      while ((above = this.host.chatState.get(shownOn)?.subagent?.parentChatId)) shownOn = above;
      const { access, ...rest } = raise;
      this.raise(
        shownOn,
        { ...rest, requestId: approvalId, tool: access.title, args: {}, access, own: true },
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
        ...(perm.levels !== undefined ? { levels: perm.levels } : {}),
      },
      seq: this.host.events.nextSeq(chatId),
      ...(window
        ? { expiry: { at: this.host.now() + window.timeoutMs, windowMs: window.timeoutMs } }
        : {}),
      branchId: resolvedBranch,
    };
    const restricted = this.host.permissionMode.restrictedNow(heldBy);
    const access = perm.access
      ? { access: perm.access }
      : perm.own === undefined
        ? accessOf(tool, {
            restricted,
            hostId: this.host.opts.hostId,
            grantable: perm.grants !== undefined,
            ...(perm.family ? { family: perm.family } : {}),
          })
        : undefined;
    if (access) Object.assign(ev.request, access);
    if (perm.transient) this.transient.add(requestId);
    const waiting = perm.own === undefined ? this.wait(requestId) : undefined;
    this.hold({
      ev,
      since,
      heldBy,
      ...(perm.own ? { own: true as const } : {}),
      ...(perm.callId !== undefined ? { callId: perm.callId } : {}),
      ...(perm.grants !== undefined ? { grants: perm.grants } : {}),
      ...(restricted ? { restricted: true as const } : {}),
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
  protected hold(request: Request): void {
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
}
