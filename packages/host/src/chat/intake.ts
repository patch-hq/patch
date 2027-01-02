import { askFolderTrust } from '../permission/folderCard.js';
import { PERMISSION_ID } from '../permission/late.js';
import { type MaybeAsync } from '../session/maybeAsync.js';
import { parseGoalCommand, SPECIAL_THREAD_IDS, type ChatStoppedEvent } from '@patch/wire';
import { type SendInputOptions } from '../sendOptions.js';
import type { ChatState } from '../chatState.js';
import type { TurnEnd } from '../turnControl.js';
import type { ChatPart } from './context.js';
import { buildHookAdviceBlock } from './agentResponseHooks.js';
import { attachmentBlockOf, buildPrompt, withAttachments, type PromptHost } from './prompt.js';
import { isPersonsMessage, type ForkRun } from './turnRequest.js';

export type IntakeHost = ChatPart<
  | 'admission'
  | 'attachments'
  | 'branches'
  | 'chatEvents'
  | 'chatLog'
  | 'delegates'
  | 'folderTrust'
  | 'permissions'
  | 'goals'
  | 'hostFacts'
  | 'lifecycle'
  | 'panels'
  | 'permissionMode'
  | 'snooze'
  | 'preflight'
  | 'sessionTurns'
  | 'turnControl'
  | 'turnOrigins'
  | 'screen'
  | 'userEdits'
  | 'voice'
  | 'wake'
  | 'stopChat',
  'directCallNote' | 'onDrawnTurnStarted' | 'onTurnCommitted' | 'preprocessInput' | 'sleepGuard'
>;

/**
 * The one door a turn comes in by: a person's message, a job, a wake, a hook, another agent, a spawn's first
 * prompt. A message is admitted, turned into a prompt and handed to the branch's session, which takes it into the
 * turn running or queues it behind; the branch's runner decides when a turn starts.
 */
export class Intake {
  /** Chats with work in hand: a turn running, queued or waiting to go. */
  readonly pumping = new Set<string>();
  private readonly sleepHolds = new Map<string, () => void>();

  constructor(private readonly host: IntakeHost) {}

  /** What the agent is given for a message sent to a chat that runs over a session. */
  sessionMessage(req: SendInputOptions): MaybeAsync<string> {
    if (req.branchId !== undefined && req.branchId !== this.activeBranchOf(req.chatId))
      return this.sideBranchMessage(req);
    const state = this.host.chatState.require(req.chatId);
    const prompt = buildPrompt(this.promptHost(req), state, req);
    const manager = req.chatId === SPECIAL_THREAD_IDS.manager && !req.fork;
    return manager
      ? this.host.preflight.managerPrefix(req.chatId, state).then((prefix) => prefix + prompt)
      : prompt;
  }

  /** A side branch's prompt is its text and its attachments: the chat's reminders are the active branch's. */
  private sideBranchMessage(req: SendInputOptions): string {
    return withAttachments(
      req.message,
      attachmentBlockOf(this.promptHost(req), req.chatId, req.attachments),
    );
  }

  /**
   * Only a person's new message is free of the chat's restriction. A message whose sender keeps no
   * mark of its own, and a retry, is as restricted as the chat it lands in. A panel's is
   * restricted too when a restricted turn wrote the panel.
   */
  private restrictedAs(req: SendInputOptions, state: ChatState): boolean {
    if (!this.host.permissionMode.marksHold()) return false;
    if (isPersonsMessage(req) && req.retryOfSeq === undefined) return req.restricted === true;
    return (
      state.restricted === true ||
      (req.panel !== undefined && this.host.panels.isRestricted(req.chatId, req.panel)) ||
      (req.restricted ?? this.host.permissionMode.restrictedNow(req.chatId))
    );
  }

  private activeBranchOf(chatId: string): string {
    return this.host.chatEvents.branchIdFor(chatId);
  }

  /** The folder-trust cards raised and not yet answered, by chat. */
  private readonly trusting = new Map<string, Promise<void>>();

  private askTrust(chatId: string): void {
    if (this.trusting.has(chatId)) return;
    const asked = askFolderTrust(this.host.permissions, this.host, chatId);
    const done = asked.finally(() => {
      if (this.trusting.get(chatId) === done) this.trusting.delete(chatId);
    });
    this.trusting.set(chatId, done);
    // A failure reaches whoever starts the turn, which awaits it; it is not also an unhandled rejection here.
    done.catch(() => undefined);
  }

  /** Resolves once no folder-trust card of the chat waits: what starts a turn awaits it. */
  async trustDecided(chatId: string): Promise<void> {
    await this.trusting.get(chatId);
  }

  async sendInput(req: SendInputOptions): Promise<void> {
    const state = this.host.chatState.require(req.chatId);
    // Only the host's own record of a request's outcome is a Permission line, and only it holds such an id.
    if ((req.localId ?? '').startsWith(PERMISSION_ID) !== (req.started?.type === 'permission')) {
      throw new Error(
        'A Permission line and its id belong together, and only the host writes them.',
      );
    }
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
    // Only a person's own message lifts a Stop on the chat's screen use.
    if (req.fromUser === true && isPersonsMessage(req))
      this.host.screen.session.personMessaged(req.chatId);
    // A retry of the turn that failed carries that turn on from its own record, never as a new message.
    if (req.retryOfSeq !== undefined && state.lastError != null) {
      if (await this.host.sessionTurns.carryOn(req.chatId, req.localId)) return;
    }
    if (req.restricted !== true) this.host.permissionMode.givenOtherWork(req.chatId);
    req.restricted = this.restrictedAs(req, state);
    this.host.delegates.rearm(req.chatId);
    const person = req.fromUser === true && isPersonsMessage(req);
    // A message sent while the card waits is Not now: that is settled before it cancels the card as it answers.
    if (person && this.trusting.has(req.chatId))
      void askFolderTrust(this.host.permissions, this.host, req.chatId);
    const released =
      req.deliver === undefined ? this.host.admission.answerQuestions(req) : undefined;
    // A person's message into a folder nobody has decided about raises the card, after this message has answered what it answers: it must not cancel its own card. The message is taken now; its turn
    // starts once the card is answered (`trustDecided`), for nothing that handles a frame may wait for a person.
    if (person) this.askTrust(req.chatId);
    // `/goal` is Patch's, not Claude Code's: a person's turn with it adds to the goal and goes
    // without the command.
    if (isPersonsMessage(req)) {
      const command = parseGoalCommand(req.message);
      if (command !== null) {
        const by = { person: true };
        if (command.goal === null) await this.host.goals.set(req.chatId, null, by);
        else await this.host.goals.add(req.chatId, command.goal, by);
        if (command.message === '') return;
        req.message = command.message;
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
      const activeBranchId = this.host.chatEvents.branchIdFor(req.chatId);
      if (req.branchId !== activeBranchId) {
        if (!meta?.branches.some((b) => b.branchId === req.branchId)) {
          throw new Error(`sendInput: chat ${req.chatId} has no branch ${req.branchId}`);
        }
        await this.sendToBranch({
          chatId: req.chatId,
          branchId: req.branchId,
          message: this.sideBranchMessage(req),
          localId: req.localId,
          restricted: req.restricted,
          ...(isPersonsMessage(req) && req.from === undefined && req.disabledTools !== undefined
            ? { disabledTools: req.disabledTools }
            : {}),
        });
        return;
      }
    }

    // A message is taken the moment it is sent: nothing waits before it is written down unless the prompt must be fetched.
    const built = this.sessionMessage(req);
    await this.host.sessionTurns.send(req, built instanceof Promise ? await built : built);
    // What the turn was parked on is answered by this message: it runs at once, not after the agent's reply to the refusal.
    if (released !== undefined && released > 0)
      await this.host.stopChat(req.chatId, 'message', req.localId);
  }

  /** Send input to one branch: its session takes it, now or behind what the agent is doing. */
  async sendToBranch(req: {
    chatId: string;
    branchId: string;
    message: string;
    localId: string;
    restricted?: boolean;
    fork?: ForkRun;
    disabledTools?: string[];
  }): Promise<void> {
    const { host } = this;
    const { chatId, branchId, message, localId, fork, disabledTools } = req;
    host.chatState.require(chatId);
    if (!host.branches.graph(chatId).branches.some((b) => b.branchId === branchId)) {
      throw new Error(`sendToBranch: chat ${chatId} has no branch ${branchId}`);
    }
    const sentBack = host.branches.consumeSendBacks(chatId, branchId);
    await host.sessionTurns.send(
      {
        chatId,
        branchId,
        message,
        localId,
        restricted: req.restricted === true || sentBack.restricted,
        ...(fork ? { fork } : {}),
        ...(disabledTools !== undefined ? { disabledTools } : {}),
      },
      sentBack.note + message,
    );
  }

  private promptHost(req: SendInputOptions): PromptHost {
    return {
      folderTrust: this.host.folderTrust,
      now: () => this.host.now(),
      rewrite: () => this.host.opts.preprocessInput?.(req),
      consumeSendBacks: (chatId) => {
        const { note, restricted } = this.host.branches.consumeSendBacks(
          chatId,
          this.host.chatEvents.branchIdFor(chatId),
        );
        // The agent reads it inside this message, which it restricts whoever sent the message.
        if (restricted) req.restricted = true;
        return note;
      },
      consumeVoice: (chatId) => this.host.voice.consume(chatId),
      consumeDocumentDiffs: (chatId) =>
        this.host.userEdits.consume(chatId, this.host.chatState.get(chatId)?.folder),
      directCallNote: (chatId) => this.host.opts.directCallNote?.(chatId),
      attachmentPath: (chatId, att) => this.host.attachments.resolvePath(chatId, att),
    };
  }

  /** The chat has work in hand: it is busy until `endDrain`. */
  beginDrain(chatId: string): void {
    this.pumping.add(chatId);
    const release = this.host.opts.sleepGuard?.acquire();
    if (release !== undefined) this.sleepHolds.set(chatId, release);
  }

  /** What the chat has in hand is worked through, or waits on something outside it: it is at rest. */
  endDrain(chatId: string): void {
    this.sleepHolds.get(chatId)?.();
    this.sleepHolds.delete(chatId);
    this.pumping.delete(chatId);
    this.host.hostFacts.emit(chatId);
    // spec/02 § Self-wake — "count the interval from the end of the turn": this is what arms a loop that was left
    // `waiting` on it. No-op for every chat without one.
    const rearmedLoop = this.host.wake.onTurnEnd(chatId);
    this.host.turnOrigins.settle(chatId);
    this.host.turnOrigins.endDrain(chatId);
    // The loop's next `fireAt` just moved: say so, or the wake bar sits on a stale time.
    if (rearmedLoop) this.host.emitState(chatId);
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
