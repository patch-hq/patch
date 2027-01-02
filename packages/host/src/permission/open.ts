import type { ReleaseCause } from '../turnControl.js';
import { ASK_USER_QUESTION } from '../chat/permissionPolicy.js';
import { prompts } from '../promptStore.js';
import { Announcing, type Raise } from './announce.js';
import { decide, type PermissionAnswer } from './answer.js';
import { isOwn, needsApp, type PermissionResult } from './kept.js';
import type { LateRuns } from './late.js';
import type { PermissionsHost, Request } from './requests.js';

export type { PermissionAnswer, PermissionResult, PermissionsHost, Raise, Request };

/**
 * Every approval and question a chat has put to the user and not had answered: one record per request, what
 * waits on it, and the clock of a question. An agent's tool waits in its call; a request of Patch's own waits
 * in the call that made it, or is run by the host once it is allowed, so it is never lost with the call.
 * A restart puts the same requests back (spec/02 § Host restarts). This part answers and settles them; the
 * records are `Requests`, and putting one to the person is `Announcing`.
 */
export class ChatPermissions extends Announcing {
  private late: LateRuns | undefined;

  /** What runs an allowed request its call has left. */
  setLate(late: LateRuns): void {
    this.late = late;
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
    if ((isOwn(req) || needsApp(req)) && ans.decision !== 'deny' && !ans.fromApp) {
      throw new Error(`"${tool}" on chat ${chatId} is approved only by the person in an app`);
    }
    if (
      ans.level !== undefined &&
      ans.decision !== 'deny' &&
      !req.ev.request.levels?.some((offer) => offer.level === ans.level)
    ) {
      throw new Error(`"${tool}" on chat ${chatId} was not offered at the level "${ans.level}"`);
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
    if (ans.level === 'chat' && result.approve && req.grants !== undefined)
      this.levels.grant(req.heldBy, req.grants, requestId, req.restricted === true);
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
  protected settle(req: Request, answer: PermissionResult): void {
    const { requestId, chatId } = req.ev;
    const waiting = this.calls.get(requestId);
    if (waiting?.length && this.lapsed(req)) {
      // The process that asked has a credential that will not see its turn out: its call is taken as gone, the
      // process ended, and what it asked is settled without it. A request of Patch's own is run by the host; a
      // tool's allowance is kept for the call the fresh turn makes, and a denial is told. The line starts that turn.
      const tool =
        req.ev.request.tool !== ASK_USER_QUESTION && req.run === undefined && answer.approve;
      const carried = tool ? { carried: this.host.now() } : {};
      // Its waiters are left unanswered: their process is the one being ended.
      this.calls.delete(requestId);
      const held = { ...req, answer, ...carried };
      this.requests.set(requestId, held);
      this.persist(chatId);
      void this.host.sessionTurns
        .endProcess(req.heldBy, this.branchOf(req), 'token')
        .then(() => {
          // The process is gone; the turn the line starts is the one this was kept for.
          if (held.carried !== undefined) this.awaitingTurn.add(requestId);
          this.settleLate(held, answer);
        })
        .catch((err: unknown) => {
          this.host.logger.error(
            { chatId, requestId, err },
            'the request could not be settled late',
          );
        });
      return;
    }
    this.calls.delete(requestId);
    if (waiting?.length) {
      this.requests.delete(requestId);
      this.persist(chatId);
      for (const resolve of waiting) resolve(answer);
    } else if (isOwn(req) || req.orphan) {
      this.requests.set(requestId, { ...req, answer });
      this.persist(chatId);
      this.settleLate(req, answer);
    } else if (answer.by === 'cancelled') {
      this.requests.delete(requestId);
      this.persist(chatId);
    } else {
      this.requests.set(requestId, { ...req, answer });
      this.awaitingTurn.add(requestId);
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
      // An allowance kept for the fresh turn stays until its call asks.
      if (req.carried !== undefined) return;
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

  /** A question's window ran out. */
  protected expire(requestId: string): void {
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
  protected release(chatId: string, requestId: string, cause: ReleaseCause): void {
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
