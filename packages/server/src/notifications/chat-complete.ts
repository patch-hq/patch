// Chat-completion notifications (spec/09 § Chat completion).
//
// The notifications Patch raises without an agent asking it to: a chat's turn
// settles, or fails for good, and the user is told. Everything else in this
// directory (bar awaiting-permission.ts) starts with a `patch_notify` tool call.
//
// It lives on the server for the same reason the Manager watch loop does — the
// server sees every host's chats and runs whether or not a surface is open —
// and it reads the same `chat.state` stream, but the two are independent:
// watching feeds the Manager agent, which then decides whether to interrupt,
// while this is the unconditional doorbell.
//
// It is one normal notification: the router sends it to every computer, and to
// the phone when the user has walked away.

import type { Logger } from 'pino';
import type { WireEvent } from '@patch/wire';
import { goalSetOpen, isReservedSpecialThread, isTransientChatError } from '@patch/wire';
import type { Job } from '../jobs/types.js';
import type { ChatState } from '../chat-state.js';
import type { NotificationRouter } from './router.js';
import { turnPhase, type TurnPhase } from '../chat-status.js';

/**
 * The job half of the doorbell (spec/08 § Action — `notifyOnComplete`). A job's
 * fire is a `user` turn, so a job's chat reaches this notifier like any other
 * chat's; a job that does not want a push per fire says so on its action, and
 * this is how that is read back when the chat settles.
 *
 * Injected as ONE optional object rather than two optional functions: with the
 * halves separate, wiring the link resolver and forgetting the store would
 * silently gate nothing. Absent entirely — a caller with no jobs subsystem at
 * all — means no chat is job-linked and every chat behaves as it did before
 * this existed.
 */
export interface ChatCompletionJobGate {
  /** The job that created `chatId` (`jobs/chat-links.ts`), or null if none did. */
  jobIdForChat: (chatId: string) => string | null;
  /** The stored job, or null when there is no job by that id any more. */
  job: (jobId: string) => Job | null;
}

/**
 * spec/09 § Chat completion — a chat that is a member of the currently-running
 * batch (spec/14 § Batch mode) is skipped, for both completion and failure,
 * for as long as the batch runs. Optional only so the many existing tests
 * that construct a bare notifier don't all need one; app.ts always supplies
 * the real `BatchStore`.
 */
export interface ChatCompletionBatchGate {
  isSuppressedMember: (chatId: string) => boolean;
}

export interface ChatCompletionNotifierDeps {
  /** The chat of the frame being observed, which ingest has just opened. */
  chats: Pick<ChatState, 'held'>;
  router: NotificationRouter;
  logger: Pick<Logger, 'info' | 'warn'>;
  jobs?: ChatCompletionJobGate;
  batch?: ChatCompletionBatchGate;
}

export class ChatCompletionNotifier {
  private readonly deps: ChatCompletionNotifierDeps;
  /** Last observed activity per chat, so a transition can be told from a repeat. */
  private readonly lastActivity = new Map<string, TurnPhase>();
  /**
   * Chats whose user turn has settled but which still owe work (spec/09 § A
   * chat that is not done yet). The ring waits for the real finish, which may
   * arrive on a machine turn or on no turn at all (a goal being met).
   */
  private readonly owed = new Set<string>();
  /**
   * Chats sent a person's message whose turn has not been seen running. Until it is, an idle frame is the
   * previous turn's, arriving late, and says nothing about the message.
   */
  private readonly waiting = new Set<string>();
  /**
   * Chats whose question or approval expired unanswered. Nobody is waiting on
   * the turn that carries on without them, so its finish does not ring.
   */
  private readonly expired = new Set<string>();

  constructor(deps: ChatCompletionNotifierDeps) {
    this.deps = deps;
  }

  /**
   * The host link dropped while `chatId` was mid-turn and the server resolved it
   * to `errored` itself (ws-hub). That frame is server-made and never reaches
   * `observe`, so record it here: the idle the restarted host later settles the
   * cut-off turn to is then not a running → idle edge, and nothing owed carries
   * over. A turn the host resumes goes `running` again and rings when it ends.
   */
  hostLinkLost(chatId: string): void {
    this.lastActivity.set(chatId, 'away');
    this.nothingDue(chatId);
    this.expired.delete(chatId);
  }

  /**
   * A person's message reached the chat's queue: they are waiting on the work it
   * starts, whichever turn ends it (spec/09 § Whose turn it was). A self-wake or
   * another agent's send queued behind their turn must not leave the end of it
   * silent.
   */
  userWaiting(chatId: string): void {
    this.waiting.add(chatId);
  }

  private nothingDue(chatId: string): void {
    this.owed.delete(chatId);
    this.waiting.delete(chatId);
  }

  /** Observe the chat stream and notify on each completed or failed turn. */
  observe(event: WireEvent): void {
    if (event.type === 'chat.permission_response') {
      if (event.by === 'expiry' && event.chatId !== undefined) this.expired.add(event.chatId);
      return;
    }
    // The status is the server's own, put on by the registry's gate.
    const phase = event.type === 'chat.state' ? turnPhase(event.chatStatus) : undefined;
    if (event.type !== 'chat.state' || phase === undefined) return;
    const chatId = event.chatId;
    const previous = this.lastActivity.get(chatId);
    this.lastActivity.set(chatId, phase);
    const edge = previous === 'running' && phase === 'idle';
    if ((phase === 'running' || edge) && this.waiting.delete(chatId)) this.owed.add(chatId);

    // spec/09 § A turn that failed — the edge INTO `errored`. `idle` counts as
    // a source because a pre-flight failure (folder gone, session missing)
    // errors a turn before it ever went `running`. `undefined` does not: that
    // is the first frame this process has seen for the chat, not a transition.
    if (
      phase === 'failed' &&
      previous !== undefined &&
      previous !== 'failed' &&
      previous !== 'away'
    ) {
      this.notifyFailed(event);
      return;
    }

    // The running → idle edge, or an idle frame for a chat that is owed a ring
    // (spec/09 § A chat that is not done yet). A chat spawns idle, and a later
    // `chat.state` carrying the async-generated status summary is idle → idle;
    // neither is a completed turn unless something is owed.
    if (phase !== 'idle' || !(edge || (previous === 'idle' && this.owed.has(chatId)))) {
      return;
    }

    // spec/09 § Whose turn it was. A chat finishing is only news if the user is
    // waiting on it. A turn the host started for itself — a self-wake tick, a
    // todo auto-advance, another agent's `send_to` — is the host talking to
    // itself, and a watcher on a five-minute loop would otherwise ring the
    // doorbell all day. Absent means `user`: a host predating the field never
    // sends one, and reading that as `user` keeps the behaviour it already had
    // instead of silencing it.
    if (edge && event.turnOrigin !== 'machine') this.owed.add(chatId);

    // The user never answered, so the turn that carried on without them is not
    // news they are waiting on.
    if (this.expired.delete(chatId)) {
      this.owed.delete(chatId);
      return;
    }

    // spec/09 § A turn the user stopped. A chat the user interrupted did not
    // finish, and saying it did is simply false — they pressed stop, so they
    // know where the chat got to and are not waiting on it.
    //
    // Read off THIS frame rather than from `chat.stopped`, which the host
    // emits from a different awaiter of the same aborted run: on a bare stop
    // that event lands AFTER this idle frame, so there is nothing to have
    // remembered yet, while on a stop with turns queued behind it the event
    // lands FIRST and the idle it precedes belongs to the promoted turn's real
    // completion, which must still notify. No order holds in both cases, so the
    // settling frame has to carry the fact itself.
    //
    // Absent means NOT stopped: a host predating the field never sends it, so
    // its chats keep announcing a stopped turn as finished rather than falling
    // silent on turns that really did complete.
    if (event.stoppedBy !== undefined) {
      this.nothingDue(chatId);
      return;
    }

    // spec/09 § A chat that is not done yet. The turn settled, but a backgrounded
    // command or sub-agent is still running, or the chat's goal is not yet met:
    // the chat has not finished, and what finishes it is a machine turn (or
    // nothing) that is silent on its own. Hold the ring until nothing is owed.
    // Absent `backgroundTasks` is not a count, so it holds nothing back.
    if (!this.owed.has(chatId)) return;
    const goalSet =
      event.goalSet !== undefined ? event.goalSet : (this.deps.chats.held(chatId)?.goalSet ?? null);
    if ((event.backgroundTasks ?? 0) > 0 || goalSetOpen(goalSet)) return;
    this.owed.delete(chatId);

    // The special threads each reach the user through their own channel already,
    // and the Manager's turn ending is caused by other chats finishing rather
    // than being news of its own.
    if (isReservedSpecialThread(chatId)) return;

    const chat = this.deps.chats.held(chatId);
    const status = event.status ?? chat?.status ?? 'active';
    if (status !== 'active') return this.skip(chatId, `chat is ${status}`);
    if (this.quietReason(event)) return;

    const name = chat?.name ?? chat?.preview ?? 'unnamed chat';
    // spec/09 § What the message says. The trailing text is taken from the best
    // account of what this turn DID, in that order:
    //
    //   1. `event.turnSummary` — the agent's own closing words, cut to length by
    //      the host. Nothing else here was written by the thing that did the
    //      work, so nothing else outranks it.
    //   2. `chat.statusSummary` — a model's after-the-fact reading of the
    //      settled thread. Genuinely useful, but second-hand, and it is
    //      generated asynchronously AFTER the turn settles, so on this frame it
    //      is usually the PREVIOUS turn's line or nothing at all.
    //   3. nothing — `"<name> finished"` on its own.
    //
    // The chat's `preview` is deliberately not in that list at any level: it is
    // a snippet of the chat's FIRST message, so it describes what was asked for
    // once, long ago, and never what just happened. It still resolves the NAME
    // above, where being a durable label for the chat is exactly the job.
    //
    // `turnSummary` is read off THIS frame rather than the registry row for the
    // same reason `turnStopped` and `turnOrigin` are: the row is the fold of
    // every frame so far and carries the last turn's words until this one's
    // land, while the frame is the one thing that speaks for the turn that just
    // ended.
    //
    // Absent and `null` are read identically, and neither is a fallback: absent
    // is a host that does not send the field, `null` is a turn that ended on a
    // tool call with nothing said, and both mean "this frame offers no closing
    // text" — so the message reads exactly as it read before the field existed,
    // rather than having one invented for it.
    const summary = event.turnSummary ?? chat?.statusSummary;
    const message = `${name} finished${summary ? `: ${summary}` : ''}`;

    this.send(chatId, message);
  }

  /**
   * spec/09 § A turn that failed. Same audience as a completion — the user's
   * own turns, on chats they can see — because it is the same news: the thing
   * they were waiting on is not coming. `daemon_unavailable` is the server's own
   * stand-in for a link that dropped, which the host resolves on reconnect, so it
   * is not a failure yet and does not ring.
   */
  private notifyFailed(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    const chatId = event.chatId;
    this.nothingDue(chatId);
    // The turn an expired question was silencing has ended here, so the mark
    // goes with it rather than muting whatever the user sends next.
    this.expired.delete(chatId);
    if (isTransientChatError(event.chatStatus?.reason)) return;
    if (event.turnOrigin === 'machine') return;
    if (event.stoppedBy !== undefined) return;
    if (isReservedSpecialThread(chatId)) return;

    const chat = this.deps.chats.held(chatId);
    // `errored` is itself a status some failures persist (session gone, mode
    // downgraded), so only the statuses that mean "not in the list" skip here.
    const status = event.status ?? chat?.status ?? 'active';
    if (status === 'archived' || status === 'deleted')
      return this.skip(chatId, `chat is ${status}`);
    if (this.quietReason(event)) return;

    const name = chat?.name ?? chat?.preview ?? 'unnamed chat';
    const reason = event.chatStatus?.message;
    const message = `${name} failed${reason ? `: ${oneLine(reason)}` : ''}`;
    this.send(chatId, message, true);
  }

  private skip(chatId: string, reason: string): void {
    this.deps.logger.info({ chatId, reason }, 'chat-complete: not notifying');
  }

  /**
   * Why a chat that finished or failed is still not news, logged, or undefined
   * when it is. Snooze is the router's to apply; this is what only the server's
   * chat and job records know.
   *
   * - A hidden chat is a background run (spec/04 § Hidden): it rings once it has
   *   come into the list.
   * - A job's `notifyOnComplete: false` (spec/08 § Action). The turn a job fires
   *   is a `user` turn, so nothing on the wire tells it from a composer turn;
   *   only the server holds both the chatId → jobId link and the job.
   * - A member of the running batch (spec/14 § Batch mode) is covered by the
   *   batch's own check-in.
   * - A turn the user heard in a call (spec/09 § Said in a call): the host says
   *   so on the settling frame, since only it knows what its calls said. Read
   *   off the frame, like `turnSummary`, because it describes this turn alone.
   */
  private quietReason(event: Extract<WireEvent, { type: 'chat.state' }>): string | undefined {
    const chatId = event.chatId;
    const reason =
      (event.hidden ?? this.deps.chats.held(chatId)?.hidden ?? false)
        ? 'chat is hidden'
        : event.turnSpokenInCall === true
          ? 'the user heard this turn in a call'
          : this.suppressedByJob(chatId)
            ? 'its job has notifyOnComplete off'
            : this.deps.batch?.isSuppressedMember(chatId)
              ? 'chat is in the running batch'
              : undefined;
    if (reason) this.skip(chatId, reason);
    return reason;
  }

  /**
   * True when this chat was created by a job whose action sets
   * `notifyOnComplete: false` (spec/08 § Action).
   *
   * Absent means NOTIFY — the field is default-on, so only an explicit `false`
   * suppresses. That is also what makes every job written before the field
   * existed keep the behaviour it already had.
   *
   * The gate follows the CHAT, not the turn: a turn the user types into a
   * suppressed job's chat is silent too. Deliberate — the flag names this job's
   * chats as not worth a doorbell, and nothing on the wire tells a fire's turn
   * apart from a person's in the same chat, so inferring one would be a guess.
   *
   * NO FALLBACK for a link whose job has gone: it NOTIFIES, and says so in the
   * log. The quiet state is the one a user has to have asked for, so an
   * unreadable job cannot be read as a request for silence — and a link
   * pointing at a deleted job is a bug worth seeing rather than swallowing.
   */
  private suppressedByJob(chatId: string): boolean {
    const gate = this.deps.jobs;
    if (!gate) return false;
    const jobId = gate.jobIdForChat(chatId);
    if (jobId === null) return false;
    const job = gate.job(jobId);
    if (job === null) {
      this.deps.logger.warn(
        { chatId, jobId },
        'chat-complete: chat is linked to a job that no longer exists — notifying',
      );
      return false;
    }
    // `message` and `script` actions carry no such field, so this reads as
    // `undefined` for them and notifies — which is right: a `message` action
    // delivers into a chat the user already owns, and a `script` action has no
    // chat to settle at all.
    return 'notifyOnComplete' in job.action && job.action.notifyOnComplete === false;
  }

  private send(chatId: string, message: string, needsYou = false): void {
    void this.deps.router
      .route({ type: 'notify', chatId, message, ...(needsYou ? { needsYou } : {}) })
      .catch((err: unknown) => {
        this.deps.logger.warn(
          { chatId, err: (err as Error).message },
          'chat-complete: notify failed',
        );
      });
  }
}

/** An error message cut to notification length on one line. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  // Cut on code points: a code-unit slice can split an emoji's surrogate pair.
  const chars = Array.from(flat);
  return chars.length > FAILURE_REASON_MAX
    ? `${chars.slice(0, FAILURE_REASON_MAX - 1).join('')}…`
    : flat;
}

const FAILURE_REASON_MAX = 200;
