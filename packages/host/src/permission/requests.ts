// The requests a chat has open, in one map, and what can be asked of it. `ChatPermissions` adds how they are raised and answered.

import { isDeepStrictEqual } from 'node:util';
import type { ChatPermissionRequestEvent } from '@patch/wire';
import type { AccessCard } from '@patch/wire/access';
import type { ReleaseCause } from '../turnControl.js';
import { chatDirOf } from '../meta.js';
import type { ChatPart } from '../chat/context.js';
import { ASK_USER_QUESTION } from '../chat/permissionPolicy.js';
import type { PermissionAnswer } from './answer.js';
import {
  endsWithHost,
  isOwn,
  needsApp,
  readOpenRequests,
  writeOpenRequests,
  type OpenRequest,
  type PermissionResult,
} from './kept.js';
import { QuestionClock } from './question.js';

export type PermissionsHost = ChatPart<
  | 'turnControl'
  | 'permissionMode'
  | 'turnOrigins'
  | 'lifecycle'
  | 'snooze'
  | 'sessionTurns'
  | 'liveChats'
  | 'folderTrust'
  | 'mcpIdentity',
  'hostId'
>;

export type Request = OpenRequest;

/** What a call is shown as and asks to run: its input, its description and its card. */
export interface Shown {
  args: Record<string, unknown>;
  description: string | undefined;
  access: AccessCard | undefined;
}

const sameShown = (request: ChatPermissionRequestEvent['request'], shown: Shown): boolean =>
  isDeepStrictEqual(request.args, shown.args) &&
  request.description === shown.description &&
  isDeepStrictEqual(request.access, shown.access);

export const asArgs = (args: unknown): Record<string, unknown> =>
  args && typeof args === 'object' ? (args as Record<string, unknown>) : {};

export abstract class Requests {
  /** Every request kept, by id. One with an `answer` is settled and only waits to be run or collected. */
  protected readonly requests = new Map<string, Request>();
  /** Asked of this host's person and of nobody's call: a message answers it. */
  protected readonly transient = new Set<string>();

  /** The kept answers whose turn is under way: the end of that turn ends them. */
  protected readonly awaitingTurn = new Set<string>();

  /** What waits on each request: the call that asked, and any identical ones the server gave the same id. */
  protected readonly calls = new Map<string, Array<(result: PermissionResult) => void>>();
  /** The clock of a question, and what a surface tells it (`QuestionClock`). */
  readonly clock: QuestionClock;

  constructor(protected readonly host: PermissionsHost) {
    this.clock = new QuestionClock({
      host,
      requests: () => this.requests.values(),
      expire: (requestId) => this.expire(requestId),
    });
  }

  abstract respond(ans: PermissionAnswer): void;
  protected abstract settle(req: Request, answer: PermissionResult): void;
  protected abstract hold(request: Request): void;
  protected abstract expire(requestId: string): void;
  protected abstract release(chatId: string, requestId: string, cause: ReleaseCause): void;

  protected unanswered(): Request[] {
    return [...this.requests.values()].filter((r) => r.answer === undefined);
  }

  private openOn(chatId: string): Request[] {
    return this.unanswered().filter((r) => r.ev.chatId === chatId);
  }

  /** The requests outstanding on `chatId`, oldest first. */
  requestsFor(chatId: string): ChatPermissionRequestEvent[] {
    return this.openOn(chatId).map((r) => r.ev);
  }

  /** Every request outstanding on this host, for a server that holds approvals only while it runs. */
  snapshot(): ChatPermissionRequestEvent[] {
    return this.unanswered().map((r) => r.ev);
  }

  hasPending(chatId: string): boolean {
    return this.openOn(chatId).length > 0;
  }

  /** Whether an answer is kept on `chatId` for a call that has not asked for it. */
  hasKept(chatId: string): boolean {
    return [...this.requests.values()].some(
      (r) => r.ev.chatId === chatId && r.answer !== undefined,
    );
  }

  /** When each request outstanding on `chatId` was asked. */
  pendingSince(chatId: string): number[] {
    return this.openOn(chatId).map((r) => r.since);
  }

  /**
   * Whether a card waits, in any chat, that input to this computer's screen could answer in the person's
   * place: a sensitive action's, or any at all when outside content is behind the input. Names the first.
   */
  heldFromScreen(restricted: boolean): { chatId: string; requestId: string } | undefined {
    const held = this.unanswered().find((held) => restricted || isOwn(held));
    return held && { chatId: held.ev.chatId, requestId: held.ev.requestId };
  }

  /**
   * The approvals outstanding on `chatId` that a spoken yes or no may answer, oldest first: not a question,
   * which neither answers, nor anything that needs the person in an app: a sensitive action, trust for a folder.
   */
  approvalsFor(chatId: string): ChatPermissionRequestEvent[] {
    return this.openOn(chatId)
      .filter(
        (held) => held.ev.request.tool !== ASK_USER_QUESTION && !isOwn(held) && !needsApp(held),
      )
      .map((held) => held.ev);
  }

  protected persist(chatId: string): void {
    const kept = [...this.requests.values()].filter((r) => r.ev.chatId === chatId);
    if (kept.length > 0) this.host.liveChats.add(chatId);
    writeOpenRequests(chatDirOf(this.host.metaStore, chatId), kept);
  }

  /** Put back what the last host had open on a chat being loaded, before anyone is told what the chat waits on. */
  restore(chatId: string): void {
    for (const held of readOpenRequests(chatDirOf(this.host.metaStore, chatId))) {
      this.requests.set(held.ev.requestId, held);
      if (held.answer !== undefined && !isOwn(held)) this.awaitingTurn.add(held.ev.requestId);
      if (held.answer) this.settle(held, held.answer);
      else this.hold(held);
    }
  }

  /** Close the cards of `restore` that nothing can act on, and start the clock of a question, which has a fresh window. */
  resume(chatId: string): void {
    for (const r of [...this.requests.values()]) {
      if (r.ev.chatId === chatId && !this.calls.has(r.ev.requestId) && endsWithHost(r))
        this.respond({
          requestId: r.ev.requestId,
          decision: 'deny',
          by: 'cancelled',
          cause: 'ended',
        });
    }
    this.persist(chatId);
    this.clock.refresh(chatId);
  }

  /**
   * The agent process of a branch is gone, in a crash or because the last host did not outlive it: its calls
   * will not ask again, so what only it could run is over. A request of Patch's own waits on, for the host runs it.
   */
  processGone(chatId: string, branchId: string): void {
    for (const r of [...this.requests.values()]) {
      if (
        r.ev.chatId !== chatId ||
        r.ev.branchId !== branchId ||
        r.callId === undefined ||
        r.carried !== undefined
      )
        continue;
      if (r.answer) this.collect(r);
      else if (r.ev.request.tool === ASK_USER_QUESTION) {
        // Its answer is still wanted: the host tells the fresh turn, since the call that asked has gone.
        this.calls.delete(r.ev.requestId);
        this.requests.set(r.ev.requestId, { ...r, orphan: true });
        this.persist(chatId);
      } else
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

  /**
   * A call asking again for the request the last host kept for it: its answer if it has one, else it waits on it.
   * It is the same call only when everything the person was shown and everything that will run is the same: the
   * tool, its input, its description and card, and the call's own id. An answer kept for a fresh turn (its process
   * was ended) is for a call of a new process, so its id is the one thing that cannot match. Anything else asks.
   */
  reAsk(
    chatId: string,
    tool: string,
    callId: string | undefined,
    shown: Shown,
    branchId: string = this.host.events.branchIdFor(chatId),
  ): Promise<PermissionResult> | undefined {
    // What a restricted turn asks is never answered by what was allowed before: it asks.
    const restricted = this.host.permissionMode.restrictedNow(chatId);
    const again = [...this.requests.values()].find(
      (r) =>
        !(restricted && r.answer !== undefined) &&
        !this.calls.has(r.ev.requestId) &&
        r.ev.chatId === chatId &&
        r.ev.branchId === branchId &&
        r.ev.request.tool === tool &&
        !isOwn(r) &&
        (r.carried !== undefined || r.callId === callId) &&
        sameShown(r.ev.request, shown),
    );
    if (!again) return undefined;
    if (again.answer) {
      this.collect(again);
      return Promise.resolve(again.answer);
    }
    return this.wait(again.ev.requestId);
  }

  /**
   * The turn an answer was kept for has ended: a call it did not make is not the one the person allowed. What
   * `restore` found waits for the next turn to end, for the one it was kept for began before the restart.
   */
  turnEnded(chatId: string, branchId: string): void {
    let any = false;
    for (const r of [...this.requests.values()]) {
      if (r.ev.chatId !== chatId || r.ev.branchId !== branchId) continue;
      if (!this.awaitingTurn.has(r.ev.requestId)) continue;
      this.requests.delete(r.ev.requestId);
      this.awaitingTurn.delete(r.ev.requestId);
      any = true;
    }
    if (any) this.persist(chatId);
  }

  /** The answer to a request an agent's call asked of the last host has been had, or never will be. */
  protected collect({ ev }: Request): void {
    this.requests.delete(ev.requestId);
    this.persist(ev.chatId);
  }

  protected join(requestId: string, resolve: (result: PermissionResult) => void): void {
    this.calls.set(requestId, [...(this.calls.get(requestId) ?? []), resolve]);
  }

  protected drop(requestId: string, resolve: (result: PermissionResult) => void): void {
    const rest = (this.calls.get(requestId) ?? []).filter((r) => r !== resolve);
    if (rest.length > 0) this.calls.set(requestId, rest);
    else this.calls.delete(requestId);
  }

  protected wait(requestId: string): Promise<PermissionResult> {
    return new Promise((resolve) => this.join(requestId, resolve));
  }
}
