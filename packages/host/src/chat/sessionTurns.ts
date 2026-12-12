// The host's side of a chat's session: it feeds the session what the chat is sent and turns what the
// session reports into the chat's turns.
//
// A turn is the span from the agent starting a message to its `result`. A message the agent starts while
// a turn is open joins it. The chat settles when the session says everything handed over has been worked
// through, which is the one place closing words, title, todos, hooks and goals run.

import { randomUUID } from 'node:crypto';
import type { WireEvent } from '@patch/wire';
import { HARNESS_TRAITS } from '../harnesses.js';
import type { SdkEnvelope } from '../sdkBackend.js';
import type { ClaudeOutput } from '../providers/claude/ClaudeSession.js';
import type { SendMode, SessionFailure, SessionMessage } from '../providers/session.js';
import { ChatSession, type CloseReason, type SessionObserver } from '../session/ChatSession.js';
import {
  Ledger,
  ledgerPath,
  messageUuid,
  type LedgerEntry,
  type TurnMeta,
} from '../session/ledger.js';
import { HARNESS_TRAITS } from '../harnesses.js';
import { SessionRegistry } from '../session/registry.js';
import { persistedUserContent } from '../history.js';
import { inspectTurn, retireTurn } from '../durableTurn.js';
import { RUNNER_PROTOCOL } from '../turnRunner.js';
import { abandonPendingDecisions } from '../pendingDecisions.js';
import { chatDirOf } from '../meta.js';
import { extractNotes } from '../notes.js';
import type { SendInputOptions } from '../sendOptions.js';
import { whileWorkingNote } from './prompt.js';
import { TurnStoppedError } from '../turnStopped.js';
import {
  LimitRefused,
  StartRefused,
  startProcess,
  wantedSpec,
  type ProcessHost,
} from './sessionProcess.js';
import { chatAtRest, settleChat, TurnLoop, type RunLoopHost } from './runLoop.js';
import { TurnRun } from './turnRun.js';
import type { TurnRequest } from './turnRequest.js';

export type SessionTurnsHost = ProcessHost & RunLoopHost;

/** The chat's session, and the turn open on it. */
interface ChatTurns {
  loop: TurnLoop | undefined;
  /** Lets whoever awaits the open turn (a stop) go once it has ended. */
  turnOver: (() => void) | undefined;
  /** The chat's latest turn: what settling the chat speaks of. */
  last: TurnRun | undefined;
  newSessionId: string | undefined;
  /** The credential the process runs on: what a live mode change is resolved against. */
  accessToken: string;
  /** Callers waiting for the chat to settle. */
  waiting: Array<() => void>;
  /** The messages shown to surfaces as waiting behind the agent's work: their queue position, and what was asked. */
  shownQueued: Map<string, { queueSeq: number; req: SendInputOptions }>;
  queueSeq: number;
}

function modeOf(req: SendInputOptions): SendMode {
  return req.sendNow ? 'now' : req.afterTurn ? 'afterTurn' : 'normal';
}

function turnMetaOf(req: SendInputOptions): TurnMeta {
  return {
    ...(req.origin === 'machine' ? { origin: 'machine' as const } : {}),
    ...(req.jobTrigger ? { jobTrigger: true } : {}),
    ...(req.hookTrigger ? { hookTrigger: req.hookTrigger } : {}),
    ...(req.goalTrigger ? { goalTrigger: req.goalTrigger } : {}),
    ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
    ...(req.deliverDrawn !== undefined ? { drawnSeq: req.deliverDrawn } : {}),
    ...(req.fork ? { fork: req.fork } : {}),
    ...(req.ahead ? { ahead: true } : {}),
    whileWorking: whileWorkingNote(req.origin),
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
    ...(turn.hookTrigger ? { hookTrigger: turn.hookTrigger } : {}),
    ...(turn.goalTrigger ? { goalTrigger: turn.goalTrigger as TurnRequest['goalTrigger'] } : {}),
    ...(turn.retryOfSeq !== undefined ? { retryOfSeq: turn.retryOfSeq } : {}),
    ...(turn.drawnSeq !== undefined ? { drawnSeq: turn.drawnSeq } : {}),
    ...(turn.fork ? { fork: turn.fork } : {}),
  };
}

export class SessionTurns {
  private readonly registry: SessionRegistry;
  private readonly chats = new Map<string, ChatTurns>();

  constructor(private readonly host: SessionTurnsHost) {
    this.registry = new SessionRegistry((chatId) => this.create(chatId));
  }

  /** Whether the chat's turns run over a session. */
  handles(chatId: string): boolean {
    return HARNESS_TRAITS[this.host.chatState.harnessOf(chatId)].chatSession;
  }

  /**
   * Take a message for the chat: it is written down, acknowledged, and given to the agent. Sent to an idle chat it
   * resolves when the chat settles or the message is refused or cut off, so a caller awaiting it has seen it run;
   * sent to one already working it resolves once the agent has it.
   */
  async send(
    input: Omit<SendInputOptions, 'localId'> & { localId?: string },
    message: string,
  ): Promise<void> {
    const { host } = this;
    const req = { ...input, localId: input.localId ?? randomUUID() };
    const { chatId } = req;
    const state = host.chatState.require(chatId);
    if (req.fork === undefined && !host.admission.forkWaiting.has(chatId))
      host.preflight.reactivateUnrunTrack(chatId);
    const session = this.registry.open(chatId);
    const working = session.state === 'busy' || session.state === 'starting';
    const mode = modeOf(req);
    const taken = session.accept({ localId: req.localId, content: message }, mode, turnMetaOf(req));
    if (taken === 'duplicate') {
      host.admission.redelivered(chatId, req.localId);
      return;
    }
    // A message already written into the chat (a voice hand-off) is in the log where it was made, not also a chip.
    if (working && req.deliverDrawn === undefined) this.queued(chatId, req, mode);
    host.liveChats.add(chatId);
    host.pump.beginDrain(chatId);
    host.admission.accepted(req, state);
    const settled = new Promise<void>((resolve) => this.turnsOf(chatId).waiting.push(resolve));
    await session.deliverOwed();
    if (!working) await settled;
  }

  /** End the turn running now so what was handed behind it runs. */
  async interrupt(chatId: string): Promise<void> {
    await this.registry.get(chatId)?.interrupt();
    // The agent's own error result for it is not passed on, so the turn ends here, not at the next settle.
    await this.endOpenTurn(this.turnsOf(chatId), undefined);
  }

  /** Withdraw everything the agent has not started and interrupt what it has. */
  async stop(chatId: string): Promise<number> {
    const withdrawn = (await this.registry.get(chatId)?.stop()) ?? [];
    for (const entry of withdrawn) this.dequeued(chatId, entry.localId, 'cancelled');
    return withdrawn.length;
  }

  /** A person cancels a message the agent has not begun; one it has is refused, as the surface that asked is told. */
  async unqueue(chatId: string, localId: string, forSurfaceId: string | undefined): Promise<void> {
    const session = this.registry.get(chatId);
    const standing = session?.standing(localId);
    if (standing === 'waiting' && (await session?.cancel(localId))) {
      this.dequeued(chatId, localId, 'cancelled');
      return;
    }
    this.refuse(chatId, localId, 'unqueue', standing, forSurfaceId);
  }

  /** Whether a person may send a waiting message now; if not, the surface that asked is told why. */
  promotable(chatId: string, localId: string, forSurfaceId: string | undefined): boolean {
    const session = this.registry.get(chatId);
    const standing = session?.standing(localId);
    if (standing === 'waiting') return true;
    this.refuse(chatId, localId, 'promote', standing, forSurfaceId);
    return false;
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
  private queued(chatId: string, req: SendInputOptions, mode: SendMode): void {
    const turns = this.turnsOf(chatId);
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
    const session = this.registry.get(chatId);
    const shown = this.turnsOf(chatId).shownQueued.get(localId);
    if (shown === undefined || session?.standing(localId) !== 'waiting') {
      this.refuse(chatId, localId, 'edit', session?.standing(localId), forSurfaceId);
      return;
    }
    if (message.trim() === '' && (shown.req.attachments?.length ?? 0) === 0) {
      await this.unqueue(chatId, localId, forSurfaceId);
      return;
    }
    const req = { ...shown.req, message };
    const built = await this.host.pump.sessionMessage(req);
    if (!(await session.edit(localId, built))) {
      this.refuse(chatId, localId, 'edit', 'delivered', forSurfaceId);
      return;
    }
    shown.req = req;
    this.announceQueued(chatId, req, modeOf(req), shown.queueSeq);
  }

  private dequeued(
    chatId: string,
    localId: string,
    reason: 'running' | 'cancelled',
    delivered?: true,
  ): void {
    if (!this.turnsOf(chatId).shownQueued.delete(localId)) return;
    this.host.opts.emit({
      type: 'chat.dequeued',
      chatId,
      localId,
      reason,
      ...(delivered ? { delivered } : {}),
    });
  }

  async close(chatId: string, reason: Parameters<SessionRegistry['close']>[1]): Promise<void> {
    await this.registry.close(chatId, reason);
  }

  async closeAll(reason: Parameters<SessionRegistry['close']>[1]): Promise<void> {
    await this.registry.closeAll(reason);
  }

  /** Close the session once the agent next settles, or at once if it has. */
  async closeWhenIdle(chatId: string, reason: CloseReason): Promise<void> {
    await this.registry.get(chatId)?.closeWhenIdle(reason);
  }

  /** The host is short of memory: let go of the session that has been idle longest. */
  releaseMemory(): Promise<string | undefined> {
    return this.registry.releaseMemory();
  }

  /** Whether the chat has an agent process running. */
  isOpen(chatId: string): boolean {
    return (this.registry.get(chatId)?.state ?? 'closed') !== 'closed';
  }

  /** A person's message the agent holds but has not begun. */
  personWaits(chatId: string): boolean {
    return this.registry.get(chatId)?.personWaits() === true;
  }

  /** Whether the chat's ledger holds a message the agent has not finished with. */
  owes(chatId: string): boolean {
    return this.registry.get(chatId)?.owes() === true;
  }

  /**
   * Pick the chat up after a host restart: take over the runner a previous host left, if one survives,
   * and hand the agent anything the ledger says it never received.
   */
  async resume(chatId: string): Promise<boolean> {
    const { host } = this;
    const session = this.registry.open(chatId);
    const config = host.opts.durableTurns;
    const onDisk = config === undefined ? undefined : inspectTurn(config, chatId);
    const [carried] = session.startedEntries();
    // A runner that serves one turn, left by a host from before sessions, has nothing the ledger waits on.
    if (onDisk !== undefined && onDisk.protocol < RUNNER_PROTOCOL && carried === undefined) {
      retireTurn(onDisk.dir);
    } else if (onDisk !== undefined && onDisk.state !== 'lost' && onDisk.localId !== undefined) {
      return this.takeOver(chatId, session, onDisk.localId, carried);
    }
    abandonPendingDecisions(chatDirOf(host.metaStore, chatId), chatId, (e) => host.opts.emit(e));
    await session.resume(undefined);
    return false;
  }

  private async takeOver(
    chatId: string,
    session: ChatSession,
    survivorId: string,
    carried: LedgerEntry | undefined,
  ): Promise<boolean> {
    const { host } = this;
    const turns = this.turnsOf(chatId);
    const survivor = await startProcess(
      host,
      chatId,
      { uuid: '', fork: undefined },
      new AbortController(),
      survivorId,
    );
    turns.newSessionId = survivor.newSessionId;
    turns.accessToken = survivor.accessToken;
    // The open turn must exist before the replay reaches it.
    if (carried !== undefined) this.reopen(chatId, turns, carried);
    await session.resume(survivor);
    return carried !== undefined;
  }

  private turnsOf(chatId: string): ChatTurns {
    let turns = this.chats.get(chatId);
    if (turns === undefined) {
      turns = {
        loop: undefined,
        turnOver: undefined,
        last: undefined,
        newSessionId: undefined,
        accessToken: '',
        waiting: [],
        shownQueued: new Map(),
        queueSeq: 0,
      };
      this.chats.set(chatId, turns);
    }
    return turns;
  }

  private create(chatId: string): ChatSession {
    const { host } = this;
    const turns = this.turnsOf(chatId);
    const ledger = new Ledger(
      ledgerPath(chatDirOf(host.metaStore, chatId)),
      () => host.now(),
      () => this.migrateOwedTurn(chatId),
    );
    return new ChatSession({
      chatId,
      ledger,
      start: async (abort) => {
        const [first] = ledger.in('accepted');
        const started = await startProcess(
          host,
          chatId,
          { uuid: first!.uuid, fork: first!.turn.fork },
          abort,
        );
        turns.newSessionId = started.newSessionId;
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
      wantedSpec: (entry) => wantedSpec(host, chatId, entry.turn.fork, turns.newSessionId),
      inLog: (localId) => host.chatLog.localIds(chatId).has(localId),
      now: () => host.now(),
      ...(host.opts.sessionIdleCloseMs !== undefined
        ? { idleCloseMs: host.opts.sessionIdleCloseMs }
        : {}),
      observer: this.observerFor(chatId, turns),
    });
  }

  /**
   * What a host from before sessions recorded as owed on the chat's meta, taken over once: a message it
   * never drew is owed to the agent still. A turn it had drawn died with its process.
   */
  private migrateOwedTurn(chatId: string): Array<SessionMessage & { turn: TurnMeta }> {
    const { host } = this;
    const owed = host.metaStore.read(chatId)?.pendingTurn;
    if (owed === undefined || owed.waitingFor === 'credit') return [];
    host.metaStore.update(chatId, (m) => {
      const { pendingTurn: _owed, strayTurns: _stray, ...rest } = m;
      return rest;
    });
    if (owed.retryOfSeq !== undefined) return [];
    const localId = owed.localId ?? randomUUID();
    return [
      {
        localId,
        uuid: messageUuid(localId),
        mode: 'normal',
        content: owed.message,
        turn: {
          ...(owed.origin === 'machine' ? { origin: 'machine' as const } : {}),
          ...(owed.jobTrigger ? { jobTrigger: true } : {}),
          ...(owed.goalTrigger ? { goalTrigger: owed.goalTrigger } : {}),
          ...(owed.fork ? { fork: owed.fork } : {}),
        },
      },
    ];
  }

  private observerFor(chatId: string, turns: ChatTurns): SessionObserver {
    return {
      started: (entry) => this.started(chatId, turns, entry),
      output: (output) => this.output(chatId, turns, (output as ClaudeOutput).envelopes),
      settle: () => this.settle(chatId, turns),
      cutOff: async () => {
        await this.endOpenTurn(turns, new TurnStoppedError());
      },
      failed: (failure) => this.failed(chatId, turns, failure),
      gaveUp: (_entries, exit) => {
        this.host.refusals.fail(
          chatId,
          'sdk_error',
          `The agent process exited (${exit.code ?? exit.signal ?? 'unknown'}) before starting the message.`,
        );
        this.release(chatId, turns, true);
      },
      requiresAction: () => undefined,
      startFailed: (entries, error) => this.startFailed(chatId, turns, entries, error),
    };
  }

  private started(chatId: string, turns: ChatTurns, entry: LedgerEntry): void {
    this.host.recovery.turnStarted(chatId);
    if (turns.loop !== undefined) {
      this.recordMerged(chatId, turns.loop.run, entry);
      this.dequeued(chatId, entry.localId, 'running', true);
    } else {
      this.begin(chatId, turns, entry, false);
      this.dequeued(chatId, entry.localId, 'running');
    }
  }

  /** The turn the log holds open belongs to a runner that survived: it carries on, and writes no second start. */
  private reopen(chatId: string, turns: ChatTurns, entry: LedgerEntry): void {
    this.begin(chatId, turns, entry, true);
  }

  private begin(chatId: string, turns: ChatTurns, entry: LedgerEntry, resumes: boolean): void {
    const { host } = this;
    const run = new TurnRun(
      {
        ...requestOf(chatId, entry),
        policy: SESSION_TURN_POLICY,
        ...(resumes ? { resumes: true } : {}),
        turnRef: {
          harness: host.chatState.harnessOf(chatId),
          sessionId: host.branches.sessionOf(chatId) ?? turns.newSessionId ?? '',
          id: entry.uuid,
        },
      },
      host.chatEvents,
    );
    if (host.preflight.beginSessionTurn(run) === false) {
      void this.registry.get(chatId)?.stop();
      return;
    }
    turns.last = run;
    turns.loop = new TurnLoop(host, run, false);
    host.runs.set(chatId, new Promise<void>((resolve) => (turns.turnOver = resolve)));
  }

  private beginUnprompted(chatId: string, turns: ChatTurns): void {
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
    if (entry.turn.origin !== 'machine') host.turnOrigins.personSpoke(chatId);
  }

  private async output(chatId: string, turns: ChatTurns, envelopes: SdkEnvelope[]): Promise<void> {
    for (const env of envelopes) {
      if (env.type === 'result' && env.sessionId !== undefined)
        this.registry.get(chatId)?.continuesSession(env.sessionId);
      // The agent speaking with nothing asked of it (a background task finished) is a turn of its own.
      if (turns.loop === undefined && env.type !== 'result') this.beginUnprompted(chatId, turns);
      if (turns.loop !== undefined) await this.feed(turns, env);
    }
  }

  private async feed(turns: ChatTurns, env: SdkEnvelope): Promise<void> {
    const { loop } = turns;
    if (loop === undefined) return;
    // A turn ended on purpose reads nothing more; its result still closes it.
    if (this.host.turnControl.stated(loop.run.chatId, loop.run.track) === undefined) {
      try {
        loop.feed(env);
      } catch (err) {
        // What the agent says can no longer be recorded: it is stopped rather than left to carry on unseen.
        await this.endOpenTurn(turns, err);
        void this.registry.get(loop.run.chatId)?.stop();
        return;
      }
    }
    if (env.type === 'result') await this.endOpenTurn(turns, undefined);
  }

  /** The open turn is over, cleanly or with `err`. Says whether there was one. */
  private async endOpenTurn(turns: ChatTurns, err: unknown): Promise<boolean> {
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

  private async settle(chatId: string, turns: ChatTurns): Promise<void> {
    const { host } = this;
    // The agent went idle with a turn still open: it ended without a result.
    const closed = await this.endOpenTurn(turns, undefined);
    if (turns.last?.naturalEnd === 'completed') settleChat(host, turns.last);
    else if (!closed) host.emitState(chatId);
    host.pump.announceStopped(chatId);
    this.release(chatId, turns);
  }

  private async failed(
    chatId: string,
    turns: ChatTurns,
    failure: SessionFailure,
  ): Promise<boolean> {
    await this.endOpenTurn(turns, failure.error);
    this.host.pump.announceStopped(chatId);
    const parked = this.host.recovery.parked(chatId) !== undefined;
    this.release(chatId, turns, parked);
    return parked;
  }

  /** A start that failed: the refusal is said already, or it is a limit the first message meets. */
  private async startFailed(
    chatId: string,
    turns: ChatTurns,
    entries: LedgerEntry[],
    error: Error,
  ): Promise<void> {
    const { host } = this;
    if (error instanceof LimitRefused && entries[0] !== undefined) {
      // The turn the limit refuses is still on the record, under a session the provider never made.
      turns.newSessionId ??= randomUUID();
      this.started(chatId, turns, entries[0]);
      await this.endOpenTurn(turns, error.failure);
    } else if (error instanceof StartRefused) {
      // The gate said why while the message was still owed; the chat's state is stated again now it is not.
      host.emitState(chatId);
    } else {
      host.opts.logger.error({ chatId, err: error }, 'a turn threw while starting');
      host.refusals.fail(chatId, 'sdk_error', `The turn could not be started: ${error.message}`);
    }
    this.release(chatId, turns);
  }

  /** Nothing more is coming for what callers sent: the chat is at rest. */
  private release(chatId: string, turns: ChatTurns, kept = false): void {
    // A failover re-run or a retry the failure just wrote down is work still to come.
    if (!kept && this.owes(chatId)) return;
    chatAtRest(this.host, chatId);
    this.host.pump.endDrain(chatId);
    for (const resolve of turns.waiting.splice(0)) resolve();
  }
}

export const SESSION_TURN_POLICY = {
  broadcast: true,
  parks: true,
  durable: false,
  settlesChat: true,
};
