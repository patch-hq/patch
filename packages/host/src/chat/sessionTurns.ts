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
import type { SdkEnvelope } from '../sdkBackend.js';
import type { ClaudeOutput } from '../providers/claude/ClaudeSession.js';
import type { SendMode, SessionFailure, SessionMessage } from '../providers/session.js';
import {
  ChatSession,
  HIDDEN_IDLE_CLOSE_MS,
  IDLE_CLOSE_MS,
  type CloseReason,
  type SessionObserver,
} from '../session/ChatSession.js';
import {
  adoptUnstampedLedger,
  Ledger,
  ledgerPath,
  messageUuid,
  type LedgerEntry,
  type TurnMeta,
} from '../session/ledger.js';
import { SessionRegistry } from '../session/registry.js';
import { persistedUserContent } from '../history.js';
import { inspectTurn, retireTurn } from '../durableTurn.js';
import { RUNNER_PROTOCOL } from '../turnRunner.js';
import { abandonPendingDecisions } from '../pendingDecisions.js';
import { chatDirOf } from '../meta.js';
import { extractNotes } from '../notes.js';
import type { SendInputOptions } from '../sendOptions.js';
import { inboundOfTurn, whenIdleNote, whileWorkingNote } from './prompt.js';
import { TurnContinuedError } from '../turnStopped.js';
import { turnKey } from '../turnControl.js';
import {
  LimitRefused,
  StartRefused,
  startProcess,
  wantedSpec,
  type ProcessBranch,
  type ProcessHost,
} from './sessionProcess.js';
import { chatAtRest, settleChat, TurnLoop, type SettleHost } from '../session/settle.js';
import type { TurnCapture } from '../context/capture.js';
import { SESSION_TURN_POLICY, SIDE_TRACK_POLICY, TurnRun } from './turnRun.js';
import type { TurnRequest } from './turnRequest.js';

export type SessionTurnsHost = ProcessHost & SettleHost;

/** One branch's session, and the turn open on it. */
interface BranchTurns {
  readonly branchId: string;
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
}

/** The side track a branch's turns are logged to: none while it is the chat's own. */
function trackOf(turns: BranchTurns): string | undefined {
  return turns.side ? turns.branchId : undefined;
}

function modeOf(req: SendInputOptions): SendMode {
  return req.sendNow ? 'now' : req.afterTurn ? 'afterTurn' : 'normal';
}

/** What the person sent, kept so a waiting message can be built again from it. */
function askedOf(req: SendInputOptions): NonNullable<TurnMeta['asked']> {
  return {
    message: req.message,
    ...(req.attachments !== undefined ? { attachments: req.attachments } : {}),
    ...(req.voicePrefix !== undefined ? { voicePrefix: req.voicePrefix } : {}),
  };
}

function turnMetaOf(req: SendInputOptions): TurnMeta {
  const inbound = inboundOfTurn(req);
  const whenIdle = whenIdleNote(inbound);
  return {
    ...(req.origin === 'machine' ? { origin: 'machine' as const } : {}),
    ...(req.jobTrigger ? { jobTrigger: true } : {}),
    ...(req.webhookDelivery ? { webhookDelivery: req.webhookDelivery } : {}),
    ...(req.hookTrigger ? { hookTrigger: req.hookTrigger } : {}),
    ...(req.goalTrigger ? { goalTrigger: req.goalTrigger } : {}),
    ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
    ...(req.deliverDrawn !== undefined ? { drawnSeq: req.deliverDrawn } : {}),
    ...(req.fork ? { fork: req.fork } : {}),
    ...(req.ahead ? { ahead: true } : {}),
    asked: askedOf(req),
    whileWorking: whileWorkingNote(inbound),
    ...(whenIdle !== undefined ? { whenIdle } : {}),
  };
}

function requestOf(chatId: string, entry: LedgerEntry): TurnRequest {
  const { turn } = entry;
  return {
    chatId,
    message: entry.content,
    localId: entry.localId,
    ...(turn.origin ? { origin: turn.origin } : {}),
    ...(turn.jobTrigger ? { jobTrigger: true } : {}),
    ...(turn.webhookDelivery ? { webhookDelivery: turn.webhookDelivery } : {}),
    ...(turn.hookTrigger ? { hookTrigger: turn.hookTrigger } : {}),
    ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger as TurnRequest['goalTrigger'] } : {}),
    ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
    ...(turn.drawnSeq !== undefined ? { drawnSeq: turn.drawnSeq } : {}),
    ...(turn.fork ? { fork: turn.fork } : {}),
  };
}

export class SessionTurns {
  private readonly registry: SessionRegistry;
  private readonly branches = new Map<string, BranchTurns>();

  constructor(private readonly host: SessionTurnsHost) {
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
      !host.admission.forkWaiting.has(chatId) &&
      this.registry.get(chatId, this.activeBranch(chatId)) === undefined
    )
      host.preflight.reactivateUnrunTrack(chatId);
    const branchId = req.branchId ?? this.activeBranch(chatId);
    if (!this.known(chatId, branchId)) throw new Error(`chat ${chatId} has no branch ${branchId}`);
    const session = this.registry.open(chatId, branchId);
    const turns = this.turnsOf(chatId, branchId);
    const side = (turns.side = this.isSide(chatId, branchId));
    const working = session.state === 'busy' || session.state === 'starting';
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
    if (side) host.events.emit({ type: 'chat.input_ack', chatId, localId: req.localId });
    else host.admission.accepted(req, state);
    const settled = new Promise<void>((resolve) => turns.waiting.push(resolve));
    await session.deliverOwed();
    if (!working) await settled;
  }

  /** The branch has work in hand: the chat's drain for the active branch, a line of its own for any other. */
  private hold(chatId: string, turns: BranchTurns, side: boolean): void {
    const { host } = this;
    if (!side) {
      host.pump.beginDrain(chatId);
      turns.holds ??= 'drain';
    } else if (turns.holds === undefined) {
      host.turnControl.openLane(chatId, turns.branchId);
      turns.holds = 'line';
    }
  }

  /** End the turn running now on the chat's active branch so what was handed behind it runs. */
  async interrupt(chatId: string): Promise<void> {
    const branchId = this.activeBranch(chatId);
    await this.registry.get(chatId, branchId)?.interrupt();
    // The agent's own error result for it is not passed on, so the turn ends here, not at the next settle.
    await this.endOpenTurn(this.turnsOf(chatId, branchId), undefined);
  }

  /** Withdraw everything the branch's agent has not started and interrupt what it has; the active branch unless one is named. */
  async stop(chatId: string, branchId = this.activeBranch(chatId)): Promise<number> {
    const withdrawn = (await this.registry.get(chatId, branchId)?.stop()) ?? [];
    const turns = this.turnsOf(chatId, branchId);
    // Stop always ends the turn: one the agent is no longer there to end (its process gone) is ended here.
    await this.endOpenTurn(turns, undefined);
    for (const entry of withdrawn) this.dequeued(chatId, turns, entry.localId, 'cancelled');
    return withdrawn.length;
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
    this.host.opts.emit({
      type: 'chat.queued',
      chatId,
      localId: req.localId,
      message: req.message,
      queueSeq,
      delivery: { when: mode === 'afterTurn' ? 'turn' : 'tool', since: this.host.now() },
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
    const built = await this.host.pump.sessionMessage(req);
    if (!(await held.session.edit(localId, built, askedOf(req)))) {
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
    const { branches, activeBranchId } = host.branches.peek(chatId);
    const carried = new Set<string>();
    for (const { branchId } of branches) {
      // The active branch is always picked up: it is where a host from before sessions left what it owed.
      if (branchId !== activeBranchId && !this.hasWork(chatId, branchId)) continue;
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
    if (onDisk !== undefined && onDisk.protocol < RUNNER_PROTOCOL) {
      retireTurn(onDisk.dir);
    } else if (onDisk !== undefined && onDisk.state !== 'lost' && onDisk.localId !== undefined) {
      return this.takeOver(chatId, branchId, session, onDisk.localId, carried);
    }
    if (!turns.side)
      abandonPendingDecisions(chatDirOf(host.metaStore, chatId), chatId, (e) => host.opts.emit(e));
    await session.resume(undefined);
    return false;
  }

  private async takeOver(
    chatId: string,
    branchId: string,
    session: ChatSession,
    survivorId: string,
    carried: LedgerEntry | undefined,
  ): Promise<boolean> {
    const turns = this.turnsOf(chatId, branchId);
    await session.takeOver(async () => {
      const survivor = await startProcess(
        this.host,
        chatId,
        this.processBranch(chatId, branchId, turns.side),
        { uuid: '', fork: undefined },
        new AbortController(),
        survivorId,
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
    return this.host.branches.peek(chatId).activeBranchId;
  }

  private known(chatId: string, branchId: string): boolean {
    return this.host.branches.peek(chatId).branches.some((b) => b.branchId === branchId);
  }

  /** A branch that is not the chat's active one: its turns are logged to its own track and are no business of the chat's. */
  private isSide(chatId: string, branchId: string): boolean {
    return branchId !== this.activeBranch(chatId);
  }

  /** Where a branch's ledger and runner live: the chat's root branch under the names a chat had before branches had their own. */
  private rootBranch(chatId: string): string {
    const root = this.host.branches.peek(chatId).branches.find((b) => b.parentBranchId === null);
    if (root === undefined) throw new Error(`chat ${chatId} has no root branch`);
    return root.branchId;
  }

  private ledgerPathOf(chatId: string, branchId: string): string {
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
      };
      this.branches.set(key, turns);
    }
    return turns;
  }

  private create(chatId: string, branchId: string): ChatSession {
    const { host } = this;
    const turns = this.turnsOf(chatId, branchId);
    const { activeBranchId } = host.branches.peek(chatId);
    adoptUnstampedLedger(
      chatDirOf(host.metaStore, chatId),
      this.rootBranch(chatId),
      activeBranchId,
    );
    const ledger = new Ledger(
      this.ledgerPathOf(chatId, branchId),
      branchId,
      () => host.now(),
      branchId === activeBranchId ? () => this.migrateOwedTurn(chatId, branchId) : undefined,
    );
    return new ChatSession({
      chatId,
      ledger,
      start: async (abort) => {
        const [first] = ledger.in('accepted');
        const started = await startProcess(
          host,
          chatId,
          this.processBranch(chatId, branchId, turns.side),
          { uuid: first!.uuid, fork: first!.turn.fork },
          abort,
        );
        turns.newSessionId = started.newSessionId;
        turns.capture = started.capture;
        turns.accessToken = started.accessToken;
        return started;
      },
      wantedLive: () => {
        const state = host.chatState.require(chatId);
        return {
          ...(state.model !== undefined ? { model: state.model } : {}),
          permissionMode: host.permissionMode.forTurn(chatId, state.model, turns.accessToken),
        };
      },
      wantedSpec: (entry) =>
        wantedSpec(
          host,
          chatId,
          turns.side ? branchId : undefined,
          entry.turn.fork,
          turns.newSessionId,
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

  /**
   * What a host from before sessions left, taken over once. A turn its log holds open was begun by the agent, so it
   * is the agent's to continue; a message it never began is owed to the agent still.
   */
  private migrateOwedTurn(
    chatId: string,
    branchId: string,
  ): Array<SessionMessage & { turn: TurnMeta; state?: 'started' }> {
    const { host } = this;
    const owed = host.metaStore.read(chatId)?.pendingTurn;
    const begun = host.chatLog.leftOpenTurns(chatId).some((t) => t.branchId === branchId);
    if (owed === undefined && (!begun || host.branches.sessionOf(chatId, undefined) === undefined))
      return [];
    if (owed?.waitingFor === 'credit') return [];
    host.metaStore.update(chatId, (m) => {
      const { pendingTurn: _owed, strayTurns: _stray, ...rest } = m;
      return rest;
    });
    if (owed?.retryOfSeq !== undefined) return [];
    const localId = owed?.localId ?? randomUUID();
    return [
      {
        localId,
        uuid: messageUuid(localId),
        mode: 'normal',
        content: owed?.message ?? '',
        ...(begun ? { state: 'started' as const } : {}),
        turn: {
          ...(owed?.origin === 'machine' ? { origin: 'machine' as const } : {}),
          ...(owed?.jobTrigger ? { jobTrigger: true } : {}),
          ...(owed?.goalTrigger ? { goalTrigger: owed.goalTrigger } : {}),
          ...(owed?.fork ? { fork: owed.fork } : {}),
        },
      },
    ];
  }

  private observerFor(chatId: string, turns: BranchTurns): SessionObserver {
    return {
      started: (entry) => this.started(chatId, turns, entry),
      output: (output) => this.output(chatId, turns, (output as ClaudeOutput).envelopes),
      settle: () => this.settle(chatId, turns),
      cutOff: async (entries) => {
        // What the agent had begun is carried on by a new process. A turn it opened itself had no message to
        // carry on: with its process gone it has said all it will, so it ends, and the chat is at rest.
        if (entries.length > 0) await this.endOpenTurn(turns, new TurnContinuedError());
        else if (turns.loop !== undefined) await this.settle(chatId, turns);
      },
      survivorLost: (error) =>
        this.host.opts.logger.error(
          { chatId, branchId: turns.branchId, err: error },
          'the runner a previous host left could not be reached: carrying its work on in a new process',
        ),
      failed: (failure) => this.failed(chatId, turns, failure),
      gaveUp: (_entries, exit) => {
        this.host.preflight.failOn(
          chatId,
          trackOf(turns),
          'sdk_error',
          `The agent process exited (${exit.code ?? exit.signal ?? 'unknown'}) before starting the message.`,
        );
        this.release(chatId, turns, true);
      },
      requiresAction: () => undefined,
      startFailed: (entries, error) => this.startFailed(chatId, turns, entries, error),
    };
  }

  private started(chatId: string, turns: BranchTurns, entry: LedgerEntry): void {
    if (!turns.side) this.host.recovery.turnStarted(chatId);
    if (turns.loop !== undefined) {
      this.recordMerged(chatId, turns.loop.run, entry);
      this.dequeued(chatId, turns, entry.localId, 'running', true);
    } else {
      this.begin(chatId, turns, entry, false);
      this.dequeued(chatId, turns, entry.localId, 'running');
    }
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
    if (host.preflight.beginSessionTurn(run) === false) {
      void this.registry.get(chatId, turns.branchId)?.stop();
      return;
    }
    if (turns.capture !== undefined) host.contextCapture.turnStarted(run, turns.capture);
    turns.capture = undefined;
    turns.last = run;
    turns.loop = new TurnLoop(host, run);
    if (!side) host.runs.set(chatId, new Promise<void>((resolve) => (turns.turnOver = resolve)));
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
    const content = persistedUserContent(entry.content);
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
          ...(entry.turn.origin === 'machine' ? { origin: 'machine' as const } : {}),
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
    for (const env of envelopes) {
      if (env.type === 'result' && env.sessionId !== undefined)
        this.registry.get(chatId, turns.branchId)?.continuesSession(env.sessionId);
      // The agent speaking with nothing asked of it (a background task finished) is a turn of its own.
      if (turns.loop === undefined && env.type !== 'result') this.beginUnprompted(chatId, turns);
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
      this.nameBranch(chatId, turns.branchId);
    } else {
      if (turns.last?.naturalEnd === 'completed') settleChat(host, turns.last);
      else if (!closed) host.emitState(chatId);
      host.pump.announceStopped(chatId);
    }
    this.release(chatId, turns);
  }

  /** A side branch is named from its first message once it has run, unless it already has a name. */
  private nameBranch(chatId: string, branchId: string): void {
    const branch = this.host.branches.peek(chatId).branches.find((b) => b.branchId === branchId);
    if (branch !== undefined && !branch.name)
      this.host.branches.generateName(
        chatId,
        branchId,
        this.host.branches.trackText(chatId, branchId).first,
      );
  }

  private async failed(
    chatId: string,
    turns: BranchTurns,
    failure: SessionFailure,
  ): Promise<boolean> {
    const { side } = turns;
    await this.endOpenTurn(turns, failure.error);
    if (!side) this.host.pump.announceStopped(chatId);
    const parked = !side && this.host.recovery.parked(chatId) !== undefined;
    this.release(chatId, turns, parked);
    return parked;
  }

  /** A start that failed: the gate said why already, or the first message meets the failure like any turn's. */
  private async startFailed(
    chatId: string,
    turns: BranchTurns,
    entries: LedgerEntry[],
    error: Error,
  ): Promise<void> {
    const { host } = this;
    const track = trackOf(turns);
    if (error instanceof StartRefused) {
      // The gate said why while the message was still owed; the chat's state is stated again now it is not.
      if (track === undefined) host.emitState(chatId);
    } else if (entries[0] !== undefined) {
      // The turn the start refused is still on the record, under a session the provider never made, and
      // its failure is decided like any other's.
      turns.newSessionId ??= randomUUID();
      this.started(chatId, turns, entries[0]);
      await this.endOpenTurn(turns, error instanceof LimitRefused ? error.failure : error);
    } else {
      host.opts.logger.error({ chatId, err: error }, 'a start failed with no message to fail');
    }
    this.release(chatId, turns);
  }

  /** Nothing more is coming for what callers sent: the branch is at rest, and the chat too once nothing else of it runs. */
  private release(chatId: string, turns: BranchTurns, kept = false): void {
    const { host } = this;
    // A failover re-run or a retry the failure just wrote down is work still to come.
    if (!kept && this.registry.get(chatId, turns.branchId)?.owes() === true) return;
    if (turns.holds === 'line' || (turns.holds === undefined && turns.side)) {
      host.turnControl.closeLane(chatId, turns.branchId);
      if (!host.turnControl.isRunning(chatId) && !host.turnControl.sideTurnRunning(chatId))
        host.browser.closeForChat(chatId);
    } else {
      chatAtRest(host, chatId);
      host.pump.endDrain(chatId);
    }
    turns.holds = undefined;
    for (const resolve of turns.waiting.splice(0)) resolve();
  }
}
