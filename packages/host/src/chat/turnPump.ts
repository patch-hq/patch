import { type MaybeAsync } from '../session/maybeAsync.js';
import { randomUUID } from 'node:crypto';
import { SPECIAL_THREAD_IDS, type ChatMessageEvent, type ChatStoppedEvent } from '@patch/wire';
import { parseLeadingGoal } from '../goalCommand.js';
import { persistedUserContent } from '../history.js';
import { extractNotes } from '../notes.js';
import type { PendingTurn } from '../restartResume.js';
import { turnRequestOf, type SendInputOptions } from '../sendOptions.js';
import type { DarkWake } from '../darkWake.js';
import type { TurnEnd } from '../turnControl.js';
import type { ChatPart } from './context.js';
import { buildHookAdviceBlock } from './agentResponseHooks.js';
import { buildPrompt, type PromptHost } from './prompt.js';
import { isPersonsMessage, type ForkRun, type TurnRequest } from './turnRequest.js';

/** How often a turn held for a sleeping host asks whether it has woken. */
const WAKE_POLL_MS = 15_000;

export type TurnPumpHost = ChatPart<
  | 'admission'
  | 'attachments'
  | 'branches'
  | 'chatEvents'
  | 'delegates'
  | 'docs'
  | 'goals'
  | 'hostFacts'
  | 'lifecycle'
  | 'recovery'
  | 'sideTurns'
  | 'snooze'
  | 'preflight'
  | 'sessionTurns'
  | 'turnControl'
  | 'turnOrigins'
  | 'voice'
  | 'wake'
  | 'runQuery'
  | 'stopChat',
  'directCallNote' | 'onDrawnTurnStarted' | 'onTurnCommitted' | 'preprocessInput' | 'sleepGuard'
>;

/**
 * The per-chat serial pump: a message is admitted, turned into a prompt, and run now if the chat is
 * idle or queued behind the turn that is running; the turns that follow drain from the same pump.
 * One path for a person's message, a host's own re-run and a spawn's first prompt.
 */
export class TurnPump {
  /**
   * Chats with an active serial pump — a turn is running OR its queue is draining. This is the
   * SINGLE guard that gates "enqueue behind the running turn" vs "run now": set synchronously before
   * the pump's first `await`, so concurrent `sendInput` calls can't both start a turn (no race).
   */
  readonly pumping = new Set<string>();
  /** The turn currently being run, keyed by chatId: what `persistPendingTurn` writes to meta.json. */
  readonly runningTurn = new Map<string, PendingTurn>();
  /** Chats whose turn is held until the host is fully awake, and since when. */
  readonly waitingForWakeSince = new Map<string, number>();
  /**
   * What runs after the current turn without the server: the turn this host itself owes
   * (a failover re-run, a retry), and a message for a subagent, which the server never sees.
   */
  private readonly owedNext = new Map<string, TurnRequest[]>();
  private readonly sleepHolds = new Map<string, () => void>();

  constructor(private readonly host: TurnPumpHost) {}

  /** What the agent is given for a message sent to a chat that runs over a session. */
  sessionMessage(req: SendInputOptions): MaybeAsync<string> {
    const state = this.host.chatState.require(req.chatId);
    const prompt = buildPrompt(this.promptHost(req), state, req);
    const manager = req.chatId === SPECIAL_THREAD_IDS.manager && !req.fork;
    return manager
      ? this.host.preflight.managerPrefix(req.chatId, state).then((prefix) => prefix + prompt)
      : prompt;
  }

  async sendInput(req: SendInputOptions): Promise<void> {
    const state = this.host.chatState.require(req.chatId);
    if (this.host.lifecycle.movingOut.has(req.chatId)) {
      throw new Error('This chat is moving to another host; send it again once it has arrived.');
    }

    // Archived means stopped: only a person, another agent's `patch_send_to` or a job's own fire
    // bring it back. Patch's internal deliveries (check-in, goal check, wake) are dropped, not run.
    if (
      state.status === 'archived' &&
      req.fromUser !== true &&
      req.fromAgent === undefined &&
      req.jobTrigger !== true
    ) {
      this.host.logger.info(
        { chatId: req.chatId, origin: req.origin ?? 'user' },
        'dropped an internal delivery to an archived chat',
      );
      return;
    }
    this.host.delegates.rearm(req.chatId);
    // Carries the drawn turn through the queue by localId, without a field on every hop.
    if (req.deliverDrawn !== undefined && req.localId !== undefined) {
      this.host.recovery.noteDrawn(req.chatId, req.localId, req.deliverDrawn);
    }
    const viaSession = this.host.sessionTurns.handles(req.chatId);
    const released =
      req.deliver === undefined ? this.host.admission.answerQuestions(req) : undefined;
    const sentBack = this.host.admission.sendBack(req, viaSession, released);
    if (sentBack !== false) {
      // A turn parked on a question was not working: the message that replaced the
      // question must not wait for the agent to finish its reply to the refusal.
      if (sentBack === 'and-stop') await this.host.stopChat(req.chatId, 'message');
      return;
    }

    // `/goal` is Patch's, not Claude Code's: a person's turn still leading with it sets the goal
    // and sends only the text after it.
    if (isPersonsMessage(req)) {
      const lead = parseLeadingGoal(req.message);
      if (lead !== null) {
        await this.host.goals.setProse(req.chatId, lead.goal);
        if (lead.message === '') return;
        req.message = lead.message;
      }
    }

    // spec/20-hooks.md — an `advise` outcome rides with the chat's NEXT turn, prepended to the
    // message so it is visible in the transcript and to the agent. Consumed once.
    if (state.pendingHookAdvice.length > 0) {
      const notes = state.pendingHookAdvice;
      state.pendingHookAdvice = [];
      req.message = `${buildHookAdviceBlock(notes)}${req.message}`;
    }

    // Any send un-archives (spec/04 § Lifecycle). It comes back where it was: `hidden` survives, so a
    // hidden job's chat returns to Hidden unless the message is a person's.
    if (state.status === 'archived') {
      await this.host.lifecycle.setArchived(req.chatId, false);
    }
    // The agent is told too, once: its own context never contains the log line.
    const archiveStopped = this.host.metaStore.read(req.chatId)?.archiveStopped;
    if (archiveStopped && archiveStopped.length > 0) {
      this.host.metaStore.update(req.chatId, (m) => ({ ...m, archiveStopped: undefined }));
      req.message = `[Patch: this chat was archived, which stopped: ${archiveStopped.join(', ')}. No results will arrive from these; restart them if still needed.]\n\n${req.message}`;
    }
    if (req.fromUser === true && state.hidden) {
      await this.host.lifecycle.setHidden(req.chatId, false);
    }
    // A person writing to a chat that came back is the first interaction with
    // its set. Another agent's message is not the user's business: a snoozed
    // chat runs it in the background and keeps its snooze.
    if (req.fromUser === true) this.host.snooze.clearBack(req.chatId);

    // spec/04 § Branching — a branch other than the active one has its own pump; the active one
    // (or none) runs through the single pump below.
    if (req.branchId !== undefined) {
      const meta = this.host.metaStore.read(req.chatId);
      const activeBranchId = meta?.activeBranchId ?? this.host.chatEvents.branchIdFor(req.chatId);
      if (req.branchId !== activeBranchId) {
        if (!meta?.branches?.some((b) => b.branchId === req.branchId)) {
          throw new Error(`sendInput: chat ${req.chatId} has no branch ${req.branchId}`);
        }
        await this.host.sideTurns.send({
          chatId: req.chatId,
          branchId: req.branchId,
          message: req.message,
          localId: req.localId,
        });
        return;
      }
    }

    if (viaSession) {
      // A message is taken the moment it is sent: nothing waits before it is written down unless the prompt must be fetched.
      const built = this.sessionMessage(req);
      await this.host.sessionTurns.send(req, built instanceof Promise ? await built : built);
      // What the turn was parked on is answered by this message: it runs at once, not after the agent's reply to the refusal.
      if (released !== undefined && released > 0) await this.host.stopChat(req.chatId, 'message');
      return;
    }
    if (!this.host.admission.admit(req, state)) return;

    const message = buildPrompt(this.promptHost(req), state, req);

    // A message the server's queue pulled at a tool boundary goes into the running
    // turn: recorded now, handed to the agent in front of its next tool result.
    if (req.deliver !== undefined) {
      req.deliver(this.deliverMidTurn(req, message));
      return;
    }
    // The turn this host itself owes (a retry, a failover re-run) is sent while the turn
    // that failed is still ending, and a subagent's messages wait for its turn: they run
    // as soon as that one is over.
    if ((req.own === true || state.subagent) && this.pumping.has(req.chatId)) {
      this.owedNext.set(req.chatId, [
        ...(this.owedNext.get(req.chatId) ?? []),
        turnRequestOf(req, message),
      ]);
      return;
    }
    // Owed from the moment it is taken: the ack above and the inbox position the
    // server is told about must not outrun the record that this turn exists.
    this.host.recovery.holdAccepted(req.chatId, {
      message: req.message,
      localId: req.localId,
      ...(req.fork ? { fork: { throughNativeId: req.fork.throughNativeId } } : {}),
      ...(req.origin && req.origin !== 'user' ? { origin: req.origin } : {}),
      ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
      ...(req.jobTrigger ? { jobTrigger: true } : {}),
      ...(req.goalTrigger ? { goalTrigger: req.goalTrigger } : {}),
    });
    // Idle: run THIS turn now, then drain anything that queues up while it (and
    // each subsequent queued turn) runs. Awaiting the full drain preserves the
    // "await sendInput ⇒ my turn ran" contract callers/tests rely on.
    await this.runTurnsFrom(turnRequestOf(req, message));
  }

  private promptHost(req: SendInputOptions): PromptHost {
    return {
      now: () => this.host.now(),
      rewrite: () => this.host.opts.preprocessInput?.(req),
      recordGoalReminder: (chatId) =>
        this.host.metaStore.update(chatId, (m) => ({
          ...m,
          goalSet: this.host.chatState.require(chatId).goalSet,
        })),
      consumeSendBacks: (chatId) =>
        this.host.branches.consumeSendBacks(
          chatId,
          this.host.metaStore.read(chatId)?.activeBranchId ??
            this.host.chatEvents.branchIdFor(chatId),
        ),
      consumeVoice: (chatId) => this.host.voice.consume(chatId),
      consumeDocumentDiffs: (chatId) => this.host.docs.consumeDiffs(chatId),
      consumeDocumentComments: (chatId) => this.host.docs.consumeComments(chatId),
      directCallNote: (chatId) => this.host.opts.directCallNote?.(chatId),
      attachmentPath: (chatId, att) => this.host.attachments.resolvePath(chatId, att),
    };
  }

  /**
   * Own the per-chat serial pump: run `firstMessage`, then drain any turns that
   * queued up while it (and each subsequent turn) ran. The single execution path
   * for both a fresh idle turn (`sendInput`) and a spawn's initial prompt — so
   * input arriving during the spawn turn queues correctly too.
   */
  async runTurnsFrom(first: TurnRequest): Promise<void> {
    const { chatId } = first;
    if (this.host.sessionTurns.handles(chatId)) {
      await this.host.sessionTurns.send(first, first.message);
      return;
    }
    this.beginDrain(chatId);
    // The turn's one identity: minted here when the caller (a spawn prompt, a
    // tick) brought none, so the owed-turn record and the turn directory name
    // the same id from the moment the turn is accepted.
    try {
      const committed = await this.host.runQuery({
        ...first,
        localId: first.localId ?? randomUUID(),
      });
      if (committed) this.host.opts.onTurnCommitted?.(chatId);
      // A stop that ended the turn has to be on the wire before anything else is
      // said about the chat (see `announceStopped`).
      this.announceStopped(chatId);
      // The turn the host owes (a failover re-run, a retry) runs next; everything
      // else waits in the server's queue.
      for (
        let next = this.owedNext.get(chatId)?.shift();
        next;
        next = this.owedNext.get(chatId)?.shift()
      ) {
        const ran = await this.host.runQuery(next);
        if (ran) this.host.opts.onTurnCommitted?.(chatId);
        this.announceStopped(chatId);
      }
    } finally {
      this.owedNext.delete(chatId);
      this.endDrain(chatId);
    }
  }

  /** The chat has work in hand: it is busy until `endDrain`. */
  beginDrain(chatId: string): void {
    this.pumping.add(chatId);
    const release = this.host.opts.sleepGuard?.acquire();
    if (release !== undefined) this.sleepHolds.set(chatId, release);
  }

  /** What the chat is owed has all been worked through, however it ended: it is at rest. */
  endDrain(chatId: string): void {
    this.sleepHolds.get(chatId)?.();
    this.sleepHolds.delete(chatId);
    this.pumping.delete(chatId);
    this.host.recovery.pumpEnded(chatId);
    this.host.hostFacts.emit(chatId, this.host.admission.sentBack.delete(chatId));
    // spec/02 § Self-wake — "count the interval from the end of the turn":
    // the chat's pump is genuinely empty now, so this is what arms a loop
    // that was left `waiting` on it (its own just-finished delivery, or an
    // unrelated turn that collided with a tick). No-op for every chat
    // without one.
    const rearmedLoop = this.host.wake.onTurnEnd(chatId);
    // A settled turn only hands `running` on to the next queued turn (see
    // runQuery), so the pump is what finally settles the chat — and it must do
    // that however it ended. When `runQuery` throws, the queue behind it is
    // abandoned right here and no turn is left to emit the idle: without this
    // the chat would claim to be running forever. Anything the turn itself
    // settled on (idle, errored, awaiting-permission) is left alone.
    if (this.host.chatState.get(chatId)?.activity === 'running') {
      this.host.turnOrigins.settle(chatId);
      this.host.chatState.setActivity(chatId, 'idle');
      this.host.emitState(chatId);
    } else if (rearmedLoop) {
      // The turn settled on something other than idle (errored,
      // awaiting-permission — its own code already emitted that), so the
      // branch above won't re-emit. The loop's next `fireAt` just moved —
      // say so, or the wake bar sits on a stale time until something else
      // happens to touch this chat's state.
      this.host.emitState(chatId);
    }
    this.host.turnOrigins.endDrain(chatId);
    // The pump is done, so the chat owes nothing. Clears the crash marker even
    // when `runQuery` threw before its own finally could (a preflight failure
    // leaves the queue behind it un-drained).
    this.persistPendingTurn(chatId);
  }

  /**
   * Take one message the server's queue pulled, into the running turn at a tool
   * boundary instead of leaving it for after the whole turn (spec/04 § Message
   * delivery). Recorded in the transcript here and announced as delivered; the
   * text for the agent is returned, to go in front of it.
   */
  private deliverMidTurn(req: SendInputOptions, message: string): string {
    const { chatId, localId } = req;
    const content = persistedUserContent(message);
    const drawn = this.host.recovery.isDrawn(chatId, localId);
    if (drawn) {
      // Already in the chat where it was said; delivered here, recorded once.
      this.host.recovery.takeDrawn(chatId, localId);
      this.host.opts.onDrawnTurnStarted?.(chatId, localId);
    } else if (content !== null) {
      this.host.chatEvents.notes(chatId, extractNotes(message));
      // Same as the turn-opening message: lift the `[Attachments]` block into
      // structured refs so the bubble shows the image, not the raw path text.
      const [hydrated] = this.host.attachments.hydrateReplay(chatId, [
        {
          type: 'chat.message',
          chatId,
          role: 'user',
          content,
          seq: this.host.chatEvents.nextSeq(chatId),
          createdAt: this.host.now(),
          localId,
          midTurn: true,
          ...(req.origin === 'machine' ? { origin: 'machine' as const } : {}),
        },
      ]);
      this.host.chatEvents.emit(hydrated as ChatMessageEvent);
    }
    if (!drawn) {
      this.host.chatEvents.emit({
        type: 'chat.dequeued',
        chatId,
        localId,
        reason: 'running',
        delivered: true,
      });
    }
    if (req.origin !== 'machine') this.host.turnOrigins.personSpoke(chatId);
    return req.origin === 'machine'
      ? `An automatic message arrived while you were working:\n\n${message}`
      : `The user sent a message while you were working:\n\n${message}`;
  }

  /**
   * Mirror "what this chat still owes the agent" — the running turn and the
   * one owed — to meta.json, so a host that is killed mid-turn leaves a record of
   * exactly what died. `hydrate` re-sends it (see `resumeInterruptedTurns`).
   *
   * Called whenever the pump's contents change. Cheap enough to do eagerly: the
   * write is the same atomic meta.json rewrite the seq mirror already performs
   * after every emit, and the pump changes far less often than that.
   *
   * A chat whose meta.json is gone (deleted mid-turn) has nothing to record and
   * nothing to resume, so a missing file is not an error here.
   */
  persistPendingTurn(chatId: string): void {
    const running = this.runningTurn.get(chatId);
    const parked = this.host.recovery.parked(chatId);
    const resumeOwed = this.host.recovery.headOwedTurn(chatId);
    // A parked turn IS the running one waiting to go round again, so one write
    // moves the turn from running to owed. A restart finds it here.
    const turn = parked ?? running ?? resumeOwed;
    if (!this.host.metaStore.read(chatId)) return;
    this.host.metaStore.update(chatId, (m) => {
      const { pendingTurn: _prev, ...rest } = m;
      return {
        ...rest,
        // A fork's `fromSessionId` stays out of meta: a host rolled back to an
        // older build reads meta strictly and would refuse the key.
        ...(turn
          ? {
              pendingTurn:
                (turn.fork as ForkRun | undefined)?.fromSessionId === undefined
                  ? turn
                  : { ...turn, fork: { throughNativeId: turn.fork!.throughNativeId } },
            }
          : {}),
        updatedAt: this.host.now(),
      };
    });
  }

  /**
   * Hold a turn until the host is in a full wake. Surfaces see
   * `waitingForWakeSince` for as long as it is held. Returns once the host
   * is awake, or the turn is stopped.
   */
  async holdUntilFullyAwake(chatId: string, watch: DarkWake, signal: AbortSignal): Promise<void> {
    this.waitingForWakeSince.set(chatId, this.host.now());
    this.host.emitState(chatId);
    this.host.logger.info(
      { chatId },
      'host is in a dark wake — holding the turn until it is fully awake',
    );
    try {
      while (!signal.aborted) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(t);
            signal.removeEventListener('abort', done);
            resolve();
          };
          const t = setTimeout(done, WAKE_POLL_MS);
          signal.addEventListener('abort', done);
        });
        if (!signal.aborted && (await watch.isFullyAwake())) break;
      }
    } finally {
      this.waitingForWakeSince.delete(chatId);
      this.host.emitState(chatId);
      this.host.logger.info({ chatId, stopped: signal.aborted }, 'wake hold over');
    }
  }

  /**
   * Emit `chat.stopped` ONCE, for whichever of the two awaiters of the aborted
   * run reaches it first.
   *
   * `chat.stopped` carries no localId, so surfaces attach it to the newest user
   * turn that is no longer queued (spec/14 § Running-turn controls). That only
   * works if it arrives BEFORE the next turn is announced as running — and it
   * did not. `stopChat` and the pump await the SAME run promise, and the pump
   * registered first, so on a promote the pump resumed first, `drainQueue`
   * emitted `chat.dequeued{running}` for the promoted turn, and only then did
   * `stopChat` emit the stop. The surface then stamped `Cancelled — turn
   * stopped` on the message that had just STARTED running, while the turn that
   * was actually interrupted got no label at all.
   *
   * So the drain announces the stop before it dequeues anything, and this stays
   * idempotent because `stopChat` still needs to announce when the queue is
   * empty and there is no drain to do it.
   */
  announceStopped(chatId: string, stated?: TurnEnd): void {
    const end = stated ?? this.host.turnControl.takeAnnouncement(chatId);
    if (!end) return;
    // A promote names itself: a surface must not have to guess interrupted from
    // stopped off whether the chat has already flipped back to `running`.
    const stopped: ChatStoppedEvent = {
      type: 'chat.stopped',
      chatId,
      reason: end.cause === 'interrupted' ? 'interrupted' : 'user-stop',
      ...(end.turnId !== undefined ? { turnId: end.turnId } : {}),
      cause: end.cause,
      ...(end.stoppedBy !== undefined ? { stoppedBy: end.stoppedBy } : {}),
    };
    this.host.chatEvents.emit(stopped);
  }
}
