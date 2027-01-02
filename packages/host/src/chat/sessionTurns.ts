// The host's side of a chat's sessions: it feeds each branch's session what the chat is sent and turns what
// the session reports into that branch's turns.
//
// A branch has its own session, its own ledger and its own process. The chat's active branch runs the chat's own
// turns; a session on any other branch runs side turns, which are logged to their own track and leave the chat's
// state alone. Which a session is can change (the user switches branch); it is read when a turn starts.
//
// A turn is the span from the agent starting a message to its `result`. A message the agent starts while
// a turn is open joins it. The chat settles when the session says everything handed over has been worked
// through, which is the one place closing words, title, todos, hooks and goals run.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { WireEvent } from '@patch/wire';
import { triggerLineOf } from '@patch/wire/rows';
import type { SdkEnvelope } from '../sdkBackend.js';
import type { ClaudeOutput } from '../providers/claude/ClaudeSession.js';
import type { SendMode, SessionFailure } from '../providers/session.js';
import {
  ChatSession,
  HIDDEN_IDLE_CLOSE_MS,
  IDLE_CLOSE_MS,
  type CloseReason,
  type SessionObserver,
} from '../session/ChatSession.js';
import { isRestrictedEntry, Ledger, ledgerPath, type LedgerEntry } from '../session/ledger.js';
import type { MaybeAsync } from '../session/maybeAsync.js';
import { SessionRegistry } from '../session/registry.js';
import { recordedUserContent } from '../history.js';
import { inspectTurn, retireTurn, turnDirFor } from '../durableTurn.js';
import { SESSION_RUNNER_PROTOCOL } from '../turnDir.js';
import { chatDirOf } from '../meta.js';
import { extractNotes } from '../notes.js';
import type { SendInputOptions } from '../sendOptions.js';
import { askedOf, modeOf, requestOf, turnMetaOf } from './turnMeta.js';
import { triggerRecord, type TurnTrigger } from './triggerRecord.js';
import { TurnContinuedError } from '../turnStopped.js';
import { statedEndOf, turnKey, type StopActor } from '../turnControl.js';
import {
  startProcess,
  wantedSpec,
  type ProcessBranch,
  type ProcessHost,
  type Survivor,
} from './sessionProcess.js';
import { releaseComputer } from './computer.js';
import { chatAtRest, settleChat, TurnLoop, type SettleHost } from '../session/settle.js';
import type { TurnCapture } from '../context/capture.js';
import { SESSION_TURN_POLICY, SIDE_TRACK_POLICY, TurnRun } from './turnRun.js';
import { Runners } from './runner/runners.js';
import { TrackRunner } from './runner/trackRunner.js';

export type SessionTurnsHost = ProcessHost & SettleHost;

/** One branch's session, and the turn open on it. */
interface BranchTurns {
  readonly branchId: string;
  /** The one thing that starts this branch's turns; made with its session. */
  runner: TrackRunner | undefined;
  /** Whether the branch is a side one, as it was when it took its work: its turns settle by that, not by a look at the graph after the chat may be gone. */
  side: boolean;
  /** What the branch's first message holds open until the session is at rest: the chat's drain, or a side branch's line. */
  holds: 'drain' | 'line' | undefined;
  loop: TurnLoop | undefined;
  /** Lets whoever awaits the open turn (a stop) go once it has ended. */
  turnOver: (() => void) | undefined;
  /** The branch's latest turn: what settling it speaks of. */
  last: TurnRun | undefined;
  newSessionId: string | undefined;
  /** What the process was handed, until a turn on it has recorded it. */
  capture: TurnCapture | undefined;
  /** The credential the process runs on: what a live mode change is resolved against. */
  accessToken: string;
  /** Callers waiting for the branch to settle. */
  waiting: Array<() => void>;
  /** The messages shown to surfaces as waiting behind the agent's work: their queue position, and what was asked. */
  shownQueued: Map<string, { queueSeq: number; req: SendInputOptions }>;
  queueSeq: number;
  /** The stops and interruptions under way. */
  readonly endings: Set<Ending>;
}

/** A stop or an interruption the agent has been asked for and has not yet answered. */
interface Ending {
  readonly by: StopActor;
  /** What the agent had not been heard to begin when it was asked: any of it that turns out to have begun was ended by this. */
  readonly unheard: ReadonlySet<string>;
  /** Whether a turn was heard to begin since. */
  endedTurn: boolean;
}

/** What the provider says only once it has the message in hand. */
const TAKEN_BY: ReadonlySet<string> = new Set([
  'assistant',
  'assistant_delta',
  'tool_use',
  'tool_result',
  'permission',
  'result',
]);

/** The agent doing something (it spoke, called a tool, thought, or a notice for the chat came), as against housekeeping. */
const doesWork = (env: SdkEnvelope): boolean =>
  TAKEN_BY.has(env.type) || env.thinking !== undefined || env.content !== undefined;

export class SessionTurns {
  private readonly registry: SessionRegistry;
  private readonly branches = new Map<string, BranchTurns>();
  readonly runners: Runners;

  constructor(private readonly host: SessionTurnsHost) {
    this.runners = new Runners(host.availability);
    this.registry = new SessionRegistry((chatId, branchId) => this.create(chatId, branchId));
  }

  /**
   * Take a message for a branch (the chat's active one unless the input names another): it is written down,
   * acknowledged, and given to the agent. Sent to an idle branch it resolves when the branch settles or the
   * message is refused or cut off, so a caller awaiting it has seen it run; sent to one already working it
   * resolves once the agent has it.
   */
  async send(
    input: Omit<SendInputOptions, 'localId'> & { localId?: string },
    message: string,
  ): Promise<void> {
    const { host } = this;
    const req = { ...input, localId: input.localId ?? randomUUID() };
    const { chatId } = req;
    const state = host.chatState.require(chatId);
    // A fork whose first turn is still running has no session noted yet, but it did run: its
    // session is open here. Only a fork with no session anywhere was cut off before it ran.
    if (
      req.branchId === undefined &&
      req.fork === undefined &&
      this.registry.get(chatId, this.activeBranch(chatId)) === undefined
    )
      host.preflight.reactivateUnrunTrack(chatId);
    const branchId = req.branchId ?? this.activeBranch(chatId);
    if (!this.known(chatId, branchId)) throw new Error(`chat ${chatId} has no branch ${branchId}`);
    const session = this.registry.open(chatId, branchId);
    const turns = this.turnsOf(chatId, branchId);
    const side = (turns.side = this.isSide(chatId, branchId));
    const working =
      session.state === 'busy' || session.state === 'starting' || session.launchInFlight;
    const mode = modeOf(req);
    const taken = session.accept({ localId: req.localId, content: message }, mode, turnMetaOf(req));
    if (taken === 'duplicate') {
      host.admission.redelivered(chatId, req.localId);
      return;
    }
    // A message already written into the chat (a voice hand-off) is in the log where it was made, not also a chip.
    if (working && req.deliverDrawn === undefined) this.queued(chatId, turns, req, mode);
    host.liveChats.add(chatId);
    this.hold(chatId, turns, side);
    if (side) {
      host.admission.takeDisabledTools(req, state);
      host.admission.ack(chatId, req.localId);
    } else host.admission.accepted(req, state);
    const settled = new Promise<void>((resolve) => turns.waiting.push(resolve));
    await session.deliverOwed();
    if (!working) await settled;
  }

  /** The branch has work in hand: the chat's drain for the active branch, a line of its own for any other. */
  private hold(chatId: string, turns: BranchTurns, side: boolean): void {
    const { host } = this;
    if (!side) {
      if (turns.holds === undefined) host.intake.beginDrain(chatId);
      turns.holds ??= 'drain';
    } else if (turns.holds === undefined) {
      host.turnControl.openLane(chatId, turns.branchId);
      turns.holds = 'line';
    }
  }

  /** End the turn running now on the chat's active branch so what was handed behind it runs: `message`, when it is for one. */
  async interrupt(chatId: string, message?: string): Promise<void> {
    const turns = this.turnsOf(chatId, this.activeBranch(chatId));
    const session = this.registry.get(chatId, turns.branchId);
    if (session === undefined) return;
    const unheard = session.waitingUuids(message);
    await this.askToEnd(turns, 'message', unheard, () => session.interrupt());
    // The agent's own error result for it is not passed on, so the turn ends here, not at the next settle. One
    // begun since is not what was interrupted.
    const track = turns.loop?.run.track;
    if (this.host.turnControl.stated(chatId, track) !== undefined)
      await this.endOpenTurn(turns, undefined);
  }

  /** Ask the branch's agent to end what it is on. A turn heard to begin only before it answers was ended by this too (`begin`). */
  private async askToEnd<T>(
    turns: BranchTurns,
    by: StopActor,
    unheard: ReadonlySet<string>,
    ask: () => Promise<T>,
  ): Promise<{ answer: T; endedTurn: boolean }> {
    const ending: Ending = { by, unheard, endedTurn: false };
    turns.endings.add(ending);
    try {
      return { answer: await ask(), endedTurn: ending.endedTurn };
    } finally {
      turns.endings.delete(ending);
    }
  }

  /**
   * Carry on the chat's newest failed turn from its own record (spec/12 § Continue): one Continue when the provider's
   * session holds it, the original when not. With no failed turn, a plain Continue. `localId` is the message that asked
   * for it, accepted once the turn is owed again.
   */
  async carryOn(chatId: string, localId?: string): Promise<boolean> {
    const { host } = this;
    const branchId = this.activeBranch(chatId);
    const session = this.registry.open(chatId, branchId);
    const turns = this.turnsOf(chatId, branchId);
    this.hold(chatId, turns, false);
    if (!session.revive()) {
      this.release(chatId, turns);
      return false;
    }
    if (localId !== undefined) {
      host.hostFacts.emit(chatId);
      host.admission.ack(chatId, localId);
    }
    await session.deliverOwed();
    return true;
  }

  /** The branches whose agent has a process. */
  liveBranches(chatId: string): string[] {
    return this.registry
      .of(chatId)
      .filter(({ session }) => session.state !== 'closed')
      .map(({ branchId }) => branchId);
  }

  /** Whether the chat's own agent is working: starting a process or busy with a turn. */
  isWorking(chatId: string): boolean {
    // A chat whose record is gone (deleted, or its home removed) has nothing working.
    const branchId = this.host.metaStore.read(chatId)?.activeBranchId;
    if (branchId === undefined) return false;
    const state = this.registry.get(chatId, branchId)?.state;
    // A turn open on the chat is work, even one the agent opened itself.
    return (
      state === 'busy' ||
      state === 'starting' ||
      this.branches.get(turnKey(chatId, branchId))?.loop !== undefined
    );
  }

  /** Why the chat's own turn waits to go, while it does. */
  waitOf(chatId: string, branchId?: string): TrackRunner['wait'] {
    // A chat whose record is gone waits for nothing.
    const track = branchId ?? this.host.metaStore.read(chatId)?.activeBranchId;
    return track === undefined ? undefined : this.turnsOf(chatId, track).runner?.wait;
  }

  /** A person pressed resume: the chat's waiting turns try once more. Whether any waited. */
  resumeNow(chatId: string): boolean {
    let waited = false;
    if (this.host.chatState.get(chatId) === undefined) return false;
    for (const { branchId } of this.host.branches.graph(chatId).branches) {
      const runner = this.branches.get(turnKey(chatId, branchId))?.runner;
      if (runner?.wait !== undefined) {
        runner.resumeNow();
        waited = true;
      }
    }
    return waited;
  }

  /** Stop one branch's running turn, or do nothing if it has none. */
  async stopBranch(chatId: string, branchId: string, by: StopActor): Promise<void> {
    const stopped = this.stop(chatId, by, branchId);
    // Stated before the turn can end, so the end it makes already carries it.
    this.host.turnControl.end(chatId, statedEndOf(by), branchId);
    await stopped;
  }

  /** Stop every branch but the chat's own. */
  async stopOthers(chatId: string, by: StopActor): Promise<void> {
    const { branches, activeBranchId } = this.host.branches.graph(chatId);
    await Promise.all(
      branches
        .filter((b) => b.branchId !== activeBranchId)
        .map((b) => this.stopBranch(chatId, b.branchId, by)),
    );
  }

  /**
   * Withdraw everything the branch's agent has not started and interrupt what it has; the active branch unless one is
   * named. Says whether messages were withdrawn and no turn was heard to begin meanwhile whose end would speak for them.
   */
  async stop(
    chatId: string,
    by: StopActor,
    branchId = this.activeBranch(chatId),
  ): Promise<boolean> {
    const turns = this.turnsOf(chatId, branchId);
    turns.runner?.withdraw();
    const session = this.registry.get(chatId, branchId);
    if (session === undefined) return false;
    const unheard = session.waitingUuids();
    const asked = await this.askToEnd(turns, by, unheard, () => session.stop());
    const { answer: withdrawn, endedTurn } = asked;
    // Stop always ends the turn: one the agent is no longer there to end (its process gone) is ended here, and
    // the branch is let go, whether or not the turn was ever heard to begin.
    const ended = await this.endOpenTurn(turns, undefined);
    const gone = session.state === 'closed' && !session.launchInFlight;
    if (ended || (gone && turns.holds !== undefined)) this.release(chatId, turns);
    for (const entry of withdrawn) this.dequeued(chatId, turns, entry.localId, 'cancelled');
    return withdrawn.length > 0 && !endedTurn;
  }

  /** A person cancels a message the agent has not begun; one it has is refused, as the surface that asked is told. */
  async unqueue(chatId: string, localId: string, forSurfaceId: string | undefined): Promise<void> {
    const held = this.holding(chatId, localId);
    if (held?.session.standing(localId) === 'waiting' && (await held.session.cancel(localId))) {
      this.dequeued(chatId, this.turnsOf(chatId, held.branchId), localId, 'cancelled');
      return;
    }
    this.refuse(chatId, localId, 'unqueue', held?.session.standing(localId), forSurfaceId);
  }

  /** Whether a person may send a waiting message now; if not, the surface that asked is told why. */
  promotable(chatId: string, localId: string, forSurfaceId: string | undefined): boolean {
    const standing = this.holding(chatId, localId)?.session.standing(localId);
    if (standing === 'waiting') return true;
    this.refuse(chatId, localId, 'promote', standing, forSurfaceId);
    return false;
  }

  /** The branch whose session holds the message. */
  private holding(chatId: string, localId: string) {
    const sessions = this.registry.of(chatId);
    return (
      sessions.find((s) => s.session.standing(localId) === 'waiting') ??
      sessions.find((s) => s.session.standing(localId) === 'delivered')
    );
  }

  private refuse(
    chatId: string,
    localId: string,
    action: 'unqueue' | 'promote' | 'edit',
    standing: 'waiting' | 'delivered' | 'unknown' | undefined,
    forSurfaceId: string | undefined,
  ): void {
    this.host.opts.emit({
      type: 'chat.queue_refused',
      chatId,
      localId,
      action,
      reason: standing === 'delivered' ? 'delivered' : 'unknown',
      ...(forSurfaceId !== undefined ? { forSurfaceId } : {}),
    });
  }

  /** A message waiting behind the agent's work is shown as waiting until it begins or is withdrawn. */
  private queued(chatId: string, turns: BranchTurns, req: SendInputOptions, mode: SendMode): void {
    const queueSeq = ++turns.queueSeq;
    turns.shownQueued.set(req.localId, { queueSeq, req });
    this.announceQueued(chatId, req, mode, queueSeq);
  }

  private announceQueued(
    chatId: string,
    req: SendInputOptions,
    mode: SendMode,
    queueSeq: number,
  ): void {
    const line = req.started ? triggerLineOf({ started: req.started }, req.message) : undefined;
    this.host.opts.emit({
      type: 'chat.queued',
      chatId,
      localId: req.localId,
      message: req.message,
      queueSeq,
      delivery: { when: mode === 'afterTurn' ? 'turn' : 'tool', since: this.host.now() },
      ...(req.from ? { from: req.from } : {}),
      ...(line ? { line } : {}),
    });
  }

  /** A person changes the text of a message the agent has not begun; it keeps its place. */
  async edit(
    chatId: string,
    localId: string,
    message: string,
    forSurfaceId: string | undefined,
  ): Promise<void> {
    const held = this.holding(chatId, localId);
    const shown = held && this.shownOrRestored(chatId, held, localId);
    if (held === undefined || shown === undefined || held.session.standing(localId) !== 'waiting') {
      this.refuse(chatId, localId, 'edit', held?.session.standing(localId), forSurfaceId);
      return;
    }
    if (message.trim() === '' && (shown.req.attachments?.length ?? 0) === 0) {
      await this.unqueue(chatId, localId, forSurfaceId);
      return;
    }
    const req = { ...shown.req, message };
    const built = await this.host.intake.sessionMessage(req);
    if (!(await held.session.edit(localId, built, askedOf(req), req.restricted))) {
      this.refuse(chatId, localId, 'edit', 'delivered', forSurfaceId);
      return;
    }
    shown.req = req;
    this.announceQueued(chatId, req, modeOf(req), shown.queueSeq);
  }

  /**
   * What a waiting message was sent as. A host that restarted since holds the message in its ledger only, so
   * it is read back from there: the chip is shown again and the edit goes ahead.
   */
  private shownOrRestored(
    chatId: string,
    held: { branchId: string; session: ChatSession },
    localId: string,
  ): { queueSeq: number; req: SendInputOptions } | undefined {
    const turns = this.turnsOf(chatId, held.branchId);
    const shown = turns.shownQueued.get(localId);
    if (shown !== undefined) return shown;
    const asked = held.session.waitingEntry(localId)?.turn.asked;
    if (asked === undefined) return undefined;
    const restored = {
      queueSeq: ++turns.queueSeq,
      req: {
        chatId,
        localId,
        message: asked.message,
        ...(asked.attachments !== undefined ? { attachments: asked.attachments } : {}),
        ...(asked.voicePrefix !== undefined ? { voicePrefix: asked.voicePrefix } : {}),
        ...(held.branchId !== this.activeBranch(chatId) ? { branchId: held.branchId } : {}),
      } as SendInputOptions,
    };
    turns.shownQueued.set(localId, restored);
    return restored;
  }

  private dequeued(
    chatId: string,
    turns: BranchTurns,
    localId: string,
    reason: 'running' | 'cancelled',
    delivered?: true,
  ): void {
    if (!turns.shownQueued.delete(localId)) return;
    this.host.opts.emit({
      type: 'chat.dequeued',
      chatId,
      localId,
      reason,
      ...(delivered ? { delivered } : {}),
    });
  }

  /** Close every session the chat has. */
  async close(chatId: string, reason: CloseReason): Promise<void> {
    await this.registry.closeChat(chatId, reason);
  }

  /** The process a chat's branch asked from has a credential that will not see a turn out. */
  credentialLapsed(chatId: string, branchId: string): boolean {
    return this.registry.get(chatId, branchId)?.credentialLapsed() ?? false;
  }

  /** End the process of one branch, and the turn it was on with it. */
  async endProcess(chatId: string, branchId: string, reason: CloseReason): Promise<void> {
    await this.registry.close(chatId, branchId, reason);
  }

  async closeAll(reason: CloseReason): Promise<void> {
    await this.registry.closeAll(reason);
  }

  /** Close each of the chat's sessions once its agent next settles, or at once if it has. */
  async closeWhenIdle(chatId: string, reason: CloseReason): Promise<void> {
    await Promise.all(this.registry.of(chatId).map((s) => s.session.closeWhenIdle(reason)));
  }

  /** The host is short of memory: let go of the session that has been idle longest. */
  releaseMemory(): Promise<string | undefined> {
    return this.registry.releaseMemory();
  }

  /** Whether any of the chat's branches has an agent process running. */
  isOpen(chatId: string): boolean {
    return this.registry.of(chatId).some((s) => s.session.state !== 'closed');
  }

  /** A person's message the branch's agent holds but has not begun. */
  personWaits(chatId: string, branchId = this.activeBranch(chatId)): boolean {
    return this.registry.get(chatId, branchId)?.personWaits() === true;
  }

  /** Whether any of the chat's ledgers holds a message its agent has not finished with. */
  owes(chatId: string): boolean {
    return this.registry.of(chatId).some((s) => s.session.owes());
  }

  /** End the chat's agent processes and their runners and drop its sessions: the sessions' own, and any a previous host left on disk with no session yet. */
  async endRunners(chatId: string): Promise<void> {
    await this.close(chatId, 'delete');
    this.registry.forget(chatId);
    const config = this.host.opts.durableTurns;
    if (config === undefined) return;
    for (const name of this.runnerDirs(chatId)) retireTurn(turnDirFor(config, chatId, name));
  }

  /** What the chat's runner directories are named, one per branch. */
  runnerDirs(chatId: string): string[] {
    const branches = this.host.metaStore.read(chatId)?.branches ?? [];
    return [chatId, ...branches.map((b) => b.branchId)];
  }

  /**
   * Pick the chat up after a host restart: each branch takes over the runner a previous host left it, if one
   * survives, and hands its agent anything its ledger says it never received. Says which branches carry on a
   * turn the log holds open.
   */
  async resume(chatId: string): Promise<Set<string>> {
    const { host } = this;
    const { branches, activeBranchId } = host.branches.graph(chatId);
    const carried = new Set<string>();
    host.permissions.resume(chatId);
    for (const { branchId } of branches) {
      // The active branch is always picked up: it is where a host from before sessions left what it owed.
      if (branchId !== activeBranchId && !this.hasWork(chatId, branchId)) {
        host.permissions.processGone(chatId, branchId);
        continue;
      }
      if (await this.resumeBranch(chatId, branchId)) carried.add(branchId);
    }
    return carried;
  }

  private hasWork(chatId: string, branchId: string): boolean {
    const config = this.host.opts.durableTurns;
    return (
      existsSync(this.ledgerPathOf(chatId, branchId)) ||
      (config !== undefined &&
        inspectTurn(config, chatId, this.dirNameOf(chatId, branchId)) !== undefined)
    );
  }

  private async resumeBranch(chatId: string, branchId: string): Promise<boolean> {
    const { host } = this;
    const session = this.registry.open(chatId, branchId);
    const turns = this.turnsOf(chatId, branchId);
    turns.side = this.isSide(chatId, branchId);
    const config = host.opts.durableTurns;
    const onDisk =
      config === undefined
        ? undefined
        : inspectTurn(config, chatId, this.dirNameOf(chatId, branchId));
    const [carried] = session.startedEntries();
    // A runner that serves one turn, left by a host from before sessions, is no process a session can carry on: it
    // is ended, and what it had begun is continued on a new one, from the ledger the older host's record became.
    if (onDisk !== undefined && onDisk.protocol < SESSION_RUNNER_PROTOCOL) {
      retireTurn(onDisk.dir);
    } else if (onDisk !== undefined && onDisk.state !== 'lost' && onDisk.localId !== undefined) {
      return this.takeOver(
        chatId,
        branchId,
        session,
        { ...onDisk, localId: onDisk.localId },
        carried,
      );
    }
    host.permissions.processGone(chatId, branchId);
    // Not awaited: the runners open once every chat has resumed, and what is owed waits on them.
    session.resume(undefined).catch((err: unknown) => {
      host.opts.logger.error({ chatId, branchId, err }, 'a chat could not carry on what it owed');
    });
    return false;
  }

  private async takeOver(
    chatId: string,
    branchId: string,
    session: ChatSession,
    left: Survivor,
    carried: LedgerEntry | undefined,
  ): Promise<boolean> {
    const turns = this.turnsOf(chatId, branchId);
    await session.takeOver(async () => {
      const survivor = await startProcess(
        this.host,
        turns.runner!.request(),
        this.processBranch(chatId, branchId, turns.side),
        {
          uuid: '',
          fork: undefined,
          restricted:
            left.restricted ?? this.host.permissionMode.inRestrictedTurn(chatId, branchId),
          pastUuids: [],
        },
        new AbortController(),
        undefined,
        left,
      );
      turns.newSessionId = survivor.newSessionId;
      turns.capture = survivor.capture;
      turns.accessToken = survivor.accessToken;
      // The open turn must exist before the replay reaches it.
      if (carried !== undefined) {
        this.reopen(chatId, turns, carried);
        if (turns.side) this.hold(chatId, turns, true);
      }
      return survivor;
    });
    return carried !== undefined;
  }

  // ---- which branch, and what that means --------------------------------------

  private activeBranch(chatId: string): string {
    return this.host.branches.graph(chatId).activeBranchId;
  }

  private known(chatId: string, branchId: string): boolean {
    return this.host.branches.graph(chatId).branches.some((b) => b.branchId === branchId);
  }

  /** A branch that is not the chat's active one: its turns are logged to its own track and are no business of the chat's. */
  private isSide(chatId: string, branchId: string): boolean {
    return branchId !== this.activeBranch(chatId);
  }

  /** Where a branch's ledger and runner live: the chat's root branch under the names a chat had before branches had their own. */
  private rootBranch(chatId: string): string {
    const root = this.host.branches.graph(chatId).branches.find((b) => b.parentBranchId === null);
    if (root === undefined) throw new Error(`chat ${chatId} has no root branch`);
    return root.branchId;
  }

  ledgerPathOf(chatId: string, branchId: string): string {
    return ledgerPath(chatDirOf(this.host.metaStore, chatId), branchId, this.rootBranch(chatId));
  }

  private dirNameOf(chatId: string, branchId: string): string {
    return branchId === this.rootBranch(chatId) ? chatId : branchId;
  }

  private processBranch(chatId: string, branchId: string, side: boolean): ProcessBranch {
    return {
      branchId,
      track: side ? branchId : undefined,
      dirName: this.dirNameOf(chatId, branchId),
    };
  }

  private turnsOf(chatId: string, branchId: string): BranchTurns {
    const key = turnKey(chatId, branchId);
    let turns = this.branches.get(key);
    if (turns === undefined) {
      turns = {
        branchId,
        runner: undefined,
        side: false,
        holds: undefined,
        loop: undefined,
        turnOver: undefined,
        last: undefined,
        newSessionId: undefined,
        capture: undefined,
        accessToken: '',
        waiting: [],
        shownQueued: new Map(),
        queueSeq: 0,
        endings: new Set(),
      };
      this.branches.set(key, turns);
    }
    return turns;
  }

  private create(chatId: string, branchId: string): ChatSession {
    const { host } = this;
    const turns = this.turnsOf(chatId, branchId);
    const ledger = new Ledger(this.ledgerPathOf(chatId, branchId), branchId, () => host.now());
    const runner = (turns.runner = new TrackRunner(host, {
      chatId,
      branchId,
      side: () => turns.side,
      ledger,
      deliver: () => session.deliverOwed(),
      refuse: (err) => session.refuse(err),
      rest: () => {
        if (turns.holds !== undefined) this.release(chatId, turns, true);
      },
      // Nothing starts until start-up has reconciled what the last host left and the shell's PATH is known.
      ready: async () => {
        await this.runners.ready();
        await host.opts.userEnv?.untilRead();
      },
      watch: (r, on) => this.runners.watch(r, on),
    }));
    const session: ChatSession = new ChatSession({
      chatId,
      ledger,
      admit: async () => {
        // A message taken into a folder nobody has decided about waits for the person's answer here, not where it was taken.
        await host.intake.trustDecided(chatId);
        const go = await runner.admit();
        // Stopped while it was asked: nothing is left to start.
        if (go !== undefined && ledger.in('accepted').length === 0) {
          this.release(chatId, turns, true);
          return undefined;
        }
        // A turn that waited gave its hold on the chat up; going again takes it back.
        if (go !== undefined) this.hold(chatId, turns, turns.side);
        else if (runner.wait !== undefined) this.drawWaiting(chatId, turns, ledger);
        return go;
      },
      start: async (abort, go) => {
        const owed = ledger.in('accepted');
        const [first] = owed;
        const started = await startProcess(
          host,
          turns.runner!.request(),
          this.processBranch(chatId, branchId, turns.side),
          {
            uuid: first!.uuid,
            fork: first!.turn.fork,
            restricted: isRestrictedEntry(first!),
            pastUuids: owed.flatMap((e) => e.pastUuids ?? []),
          },
          abort,
          go.accountId,
        );
        turns.newSessionId = started.newSessionId;
        turns.capture = started.capture;
        turns.accessToken = started.accessToken;
        return started;
      },
      wantedLive: (entry) => {
        const state = host.chatState.require(chatId);
        return {
          ...(state.model !== undefined ? { model: state.model } : {}),
          permissionMode: host.permissionMode.forTurn(
            chatId,
            state.model,
            turns.accessToken,
            branchId,
            isRestrictedEntry(entry),
          ),
        };
      },
      wantedSpec: (entry) =>
        wantedSpec(
          host,
          chatId,
          turns.side ? branchId : undefined,
          entry.turn.fork,
          turns.newSessionId,
          isRestrictedEntry(entry),
        ),
      inLog: (localId) => host.chatLog.localIds(chatId).has(localId),
      now: () => host.now(),
      keepWarm: () => this.personsChat(chatId),
      idleCloseMs: () =>
        host.chatState.get(chatId)?.hidden === true
          ? Math.min(HIDDEN_IDLE_CLOSE_MS, host.opts.sessionIdleCloseMs ?? HIDDEN_IDLE_CLOSE_MS)
          : (host.opts.sessionIdleCloseMs ?? IDLE_CLOSE_MS),
      ...(host.opts.sessionStopGraceMs !== undefined
        ? { stopGraceMs: host.opts.sessionStopGraceMs }
        : {}),
      observer: this.observerFor(chatId, turns),
    });
    return session;
  }

  /**
   * A person is in this chat: they have sent it a message (a job, wake or delegate's message does not
   * count), or its running turn is theirs, or something waits on their answer. A chat nobody talks in
   * (a job's, a patch_agent child's) has no next message worth keeping a process warm for.
   */
  private personsChat(chatId: string): boolean {
    const { host } = this;
    const state = host.chatState.get(chatId);
    if (state === undefined) return true;
    return (
      state.lastUserActivity > state.createdAt ||
      host.turnOrigins.isAttended(chatId) ||
      host.permissions.hasPending(chatId)
    );
  }

  private observerFor(chatId: string, turns: BranchTurns): SessionObserver {
    return {
      started: (entry) => this.started(chatId, turns, entry),
      output: (output) => this.output(chatId, turns, (output as ClaudeOutput).envelopes),
      settle: () => this.settle(chatId, turns),
      died: async (entries, exit) => {
        this.host.permissions.processGone(chatId, turns.branchId);
        // What the agent had begun is carried on by a new process. A turn it opened itself had no message to
        // carry on: with its process gone it has said all it will, so it ends, and the chat is at rest.
        if (entries.length > 0) await this.endOpenTurn(turns, new TurnContinuedError());
        else if (turns.loop !== undefined) await this.settle(chatId, turns);
        return this.runnerOf(turns).died(exit);
      },
      survivorLost: (error) =>
        this.host.opts.logger.error(
          { chatId, branchId: turns.branchId, err: error },
          'the runner a previous host left could not be reached: carrying its work on in a new process',
        ),
      failed: (failure) => this.failed(chatId, turns, failure),
      // What is still owed is a turn that goes round again; its runner decides whether it goes or waits.
      failureSettled: () => {
        this.release(chatId, turns);
        // What a refused start withdrew is no longer owed: the state said before that was drawn while it still was.
        this.host.emitState(chatId);
      },
      requiresAction: () => undefined,
      startFailed: (entries, error) => this.startFailed(chatId, turns, entries, error),
    };
  }

  private started(chatId: string, turns: BranchTurns, entry: LedgerEntry): MaybeAsync<void> {
    const { loop } = turns;
    if (loop === undefined) {
      this.begin(chatId, turns, entry, false);
      this.dequeued(chatId, turns, entry.localId, 'running');
      return;
    }
    // A turn ended on purpose takes nothing sent since: that is a turn of its own.
    if (
      this.host.turnControl.stated(chatId, loop.run.track) !== undefined &&
      this.endingsOf(turns, entry).length === 0
    )
      return this.endOpenTurn(turns, undefined).then(() => {
        if (!turns.side) this.host.intake.announceStopped(chatId);
        return this.started(chatId, turns, entry);
      });
    this.recordMerged(chatId, loop.run, entry);
    this.dequeued(chatId, turns, entry.localId, 'running', true);
  }

  /** The stops and interruptions under way that the message was already with the agent for. */
  private endingsOf(turns: BranchTurns, entry: LedgerEntry): Ending[] {
    return [...turns.endings].filter((ending) => ending.unheard.has(entry.uuid));
  }

  /** The turn the log holds open belongs to a runner that survived: it carries on, and writes no second start. */
  private reopen(chatId: string, turns: BranchTurns, entry: LedgerEntry): void {
    this.begin(chatId, turns, entry, true);
  }

  private begin(chatId: string, turns: BranchTurns, entry: LedgerEntry, resumes: boolean): void {
    const { host } = this;
    const { side } = turns;
    const run = new TurnRun(
      {
        ...requestOf(chatId, entry),
        policy: side ? SIDE_TRACK_POLICY : SESSION_TURN_POLICY,
        ...(side ? { track: { branchId: turns.branchId } } : {}),
        ...(resumes ? { resumes: true } : {}),
        turnRef: {
          harness: host.chatState.harnessOf(chatId),
          sessionId:
            turns.newSessionId ??
            host.branches.sessionOf(chatId, side ? turns.branchId : undefined) ??
            '',
          id: entry.uuid,
        },
      },
      host.chatEvents,
    );
    // The branch's own session decides where its turn writes, even if a fork has since made another one active.
    run.branchId = turns.branchId;
    run.runner = this.runnerOf(turns);
    if (host.preflight.beginSessionTurn(run) === false) {
      void this.registry.get(chatId, turns.branchId)?.stop();
      return;
    }
    // Drawn once: a go round again delivers the same bubble.
    if (run.userMessageSeq !== undefined)
      this.registry.get(chatId, turns.branchId)?.noteDrawn(entry.uuid, run.userMessageSeq);
    if (turns.capture !== undefined) host.contextCapture.turnStarted(run, turns.capture);
    turns.capture = undefined;
    turns.last = run;
    turns.loop = new TurnLoop(host, run);
    if (!side) host.runs.set(chatId, new Promise<void>((resolve) => (turns.turnOver = resolve)));
    for (const ending of this.endingsOf(turns, entry)) {
      ending.endedTurn = true;
      host.turnControl.end(chatId, statedEndOf(ending.by), run.track);
    }
  }

  /** What a waiting turn was asked is on the record already: the person said it, whenever a process starts. */
  private drawWaiting(chatId: string, turns: BranchTurns, ledger: Ledger): void {
    const { host } = this;
    for (const entry of ledger.in('accepted')) {
      if (entry.turn.drawnSeq !== undefined) continue;
      const run = new TurnRun(
        {
          ...requestOf(chatId, entry),
          policy: turns.side ? SIDE_TRACK_POLICY : SESSION_TURN_POLICY,
          ...(turns.side ? { track: { branchId: turns.branchId } } : {}),
        },
        host.chatEvents,
      );
      run.branchId = turns.branchId;
      const seq = host.preflight.drawWaiting(run);
      if (seq !== undefined) this.registry.get(chatId, turns.branchId)?.noteDrawn(entry.uuid, seq);
    }
  }

  private beginUnprompted(chatId: string, turns: BranchTurns): void {
    const localId = randomUUID();
    this.begin(
      chatId,
      turns,
      {
        localId,
        uuid: localId,
        mode: 'normal',
        content: '',
        state: 'started',
        acceptedAt: this.host.now(),
        turn: { origin: 'machine' },
      },
      false,
    );
  }

  /** A message the agent took into the turn already running: it is on the record where it landed. */
  private recordMerged(chatId: string, run: TurnRun, entry: LedgerEntry): void {
    const { host } = this;
    const content = recordedUserContent(entry.content, entry.turn.job);
    if (entry.turn.drawnSeq !== undefined) {
      host.opts.onDrawnTurnStarted?.(chatId, entry.localId);
    } else if (content !== null) {
      host.chatEvents.notes(chatId, extractNotes(entry.content), run.ctx);
      const [hydrated] = host.attachments.hydrateReplay(chatId, [
        {
          type: 'chat.message',
          chatId,
          role: 'user',
          content,
          seq: run.events.nextSeq(),
          createdAt: host.now(),
          localId: entry.localId,
          midTurn: true,
          ...triggerRecord(entry.turn as TurnTrigger, content),
        },
      ]);
      run.events.emit(hydrated as WireEvent);
    }
    if (run.policy.settlesChat && entry.turn.origin !== 'machine')
      host.turnOrigins.personSpoke(chatId);
  }

  private async output(
    chatId: string,
    turns: BranchTurns,
    envelopes: SdkEnvelope[],
  ): Promise<void> {
    if (envelopes.some((env) => env.type !== 'error')) this.runnerOf(turns).answered();
    // The provider took the message once it did something with it: housekeeping before that says nothing.
    if (envelopes.some((env) => TAKEN_BY.has(env.type)))
      this.registry.get(chatId, turns.branchId)?.tookOutput();
    for (const env of envelopes) {
      if (env.type === 'result' && env.sessionId !== undefined)
        this.registry.get(chatId, turns.branchId)?.continuesSession(env.sessionId);
      // The agent doing something with nothing asked of it (a background task finished) is a turn of its own.
      // Housekeeping (a command list reloaded) is not: no result would ever close the turn it opened.
      if (turns.loop === undefined && env.type !== 'result' && doesWork(env))
        this.beginUnprompted(chatId, turns);
      if (turns.loop !== undefined) await this.feed(turns, env);
    }
  }

  private async feed(turns: BranchTurns, env: SdkEnvelope): Promise<void> {
    const { loop } = turns;
    if (loop === undefined) return;
    // A turn ended on purpose reads nothing more but the answers to calls already made (a refused question's card closes); its result still closes it.
    if (
      env.type === 'tool_result' ||
      this.host.turnControl.stated(loop.run.chatId, loop.run.track) === undefined
    ) {
      try {
        loop.feed(env);
      } catch (err) {
        // What the agent says can no longer be recorded: it is stopped rather than left to carry on unseen.
        await this.endOpenTurn(turns, err);
        void this.registry.get(loop.run.chatId, turns.branchId)?.stop();
        return;
      }
    }
    if (env.type === 'result') await this.endOpenTurn(turns, undefined);
  }

  /** The open turn is over, cleanly or with `err`. Says whether there was one. */
  private async endOpenTurn(turns: BranchTurns, err: unknown): Promise<boolean> {
    const { loop } = turns;
    if (loop === undefined) return false;
    turns.loop = undefined;
    const { chatId } = loop.run;
    this.host.permissions.turnEnded(chatId, turns.branchId);
    if (await loop.finish(err)) {
      try {
        this.host.opts.onTurnCommitted?.(chatId);
      } catch (hookErr) {
        this.host.opts.logger.error({ err: hookErr, chatId }, 'turn-committed hook failed');
      }
    }
    turns.turnOver?.();
    return true;
  }

  private async settle(chatId: string, turns: BranchTurns): Promise<void> {
    const { host } = this;
    // The agent went idle with a turn still open: it ended without a result.
    const closed = await this.endOpenTurn(turns, undefined);
    if (turns.side) {
      host.titles.nameBranch(chatId, turns.branchId);
    } else {
      if (turns.last?.naturalEnd === 'completed') settleChat(host, turns.last);
      else if (!closed) host.emitState(chatId);
      host.intake.announceStopped(chatId);
    }
    this.release(chatId, turns);
  }

  private async failed(
    chatId: string,
    turns: BranchTurns,
    failure: SessionFailure,
  ): Promise<boolean> {
    await this.endOpenTurn(turns, failure.error);
    if (!turns.side) this.host.intake.announceStopped(chatId);
    return this.runnerOf(turns).takeAgain();
  }

  /** The turn could not go: it meets the refusal like any turn's failure, so it is said once, in one place. */
  private async startFailed(
    chatId: string,
    turns: BranchTurns,
    entries: LedgerEntry[],
    error: Error,
  ): Promise<boolean> {
    if (entries[0] === undefined) {
      this.host.opts.logger.error({ chatId, err: error }, 'a start failed with no message to fail');
      return false;
    }
    turns.newSessionId ??= randomUUID();
    await this.started(chatId, turns, entries[0]);
    await this.endOpenTurn(turns, error);
    return this.runnerOf(turns).takeAgain();
  }

  private runnerOf(turns: BranchTurns): TrackRunner {
    if (turns.runner === undefined) throw new Error(`branch ${turns.branchId} has no runner`);
    return turns.runner;
  }

  /** Nothing more is coming for what callers sent: the branch is at rest, and the chat too once nothing else of it runs. */
  private release(chatId: string, turns: BranchTurns, resting = false): void {
    const { host } = this;
    // What is still owed is work to come, unless its turn waits.
    if (!resting && this.registry.get(chatId, turns.branchId)?.owes() === true) return;
    if (turns.holds === 'line' || (turns.holds === undefined && turns.side)) {
      host.turnControl.closeLane(chatId, turns.branchId);
      if (!host.turnControl.isRunning(chatId) && !host.turnControl.sideTurnRunning(chatId))
        releaseComputer(host, chatId);
    } else {
      chatAtRest(host, chatId);
      host.intake.endDrain(chatId);
    }
    turns.holds = undefined;
    for (const resolve of turns.waiting.splice(0)) resolve();
  }
}
