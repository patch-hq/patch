// The one owner of how a running turn ends and of what it is parked on
// (spec/02 § Turn control).
//
// A turn can be held by things that are not the model: an approval, the agent's
// own question, a browser hand-off the user has to finish. Each registers here
// as a blocker with the way to release it. A turn ends for a stated cause —
// it was stopped (by the user or by something else), a newer message interrupted it, it failed, it was cut
// off, it completed — and that cause, never the way the stream happened to
// close, is what the log, the goal and `chat.stopped` report. Ending a turn
// releases what it was parked on, in this one place.

import type { StoppedBy, TurnEndCause, TurnOutcome } from '@patch/wire';
import type { ForkRun } from './chat/turnRequest.js';

export type { StoppedBy, TurnEndCause };

export type BlockerKind = 'permission' | 'question' | 'handoff';

/**
 * The end a caller states for a running turn: a stop (with who stopped it), a newer
 * message cutting it off, or a failure. The rest of `TurnEndCause` is only ever how
 * the run itself closed.
 */
export type StatedEnd =
  | { cause: 'stopped'; stoppedBy: StoppedBy }
  | { cause: 'interrupted' }
  | { cause: 'failed' };

/**
 * Who asks to end a turn; every caller of a stop names one, there is no default.
 * `user` is the surface user's Stop button, `other` a manager, agent, CLI, loop-guard
 * stop or an archive (both end it as `stopped`, differing in `stoppedBy`), and
 * `message` a newer message cutting it off (`interrupted`).
 */
export type StopActor = 'user' | 'other' | 'message';

export function statedEndOf(by: StopActor): StatedEnd {
  switch (by) {
    case 'user':
      return { cause: 'stopped', stoppedBy: 'user' };
    case 'other':
      return { cause: 'stopped', stoppedBy: 'other' };
    case 'message':
      return { cause: 'interrupted' };
  }
}

/** Why a blocker is let go. */
export type ReleaseCause = 'stopped' | 'interrupted' | 'failed' | 'ended' | 'message' | 'gone';

/** What a message sent while the blocker is open does to it. */
export type MessageEffect = 'answers' | 'cancels';

/**
 * What the history log records for a turn's end. A promote's interruption is a
 * stop in the log's words (the log's `interrupted` means the machine cut the
 * turn off, which restart resume reads); the cause itself rides on `chat.stopped`.
 */
export function outcomeOfEnd(cause: TurnEndCause): TurnOutcome {
  switch (cause) {
    case 'completed':
      return 'completed';
    case 'stopped':
    case 'interrupted':
      return 'stopped';
    case 'failed':
      return 'failed';
    case 'cut-off':
      return 'interrupted';
  }
}

/**
 * `stoppedBy` on the log record and `chat.turn_ended` of an end that outcome `stopped`
 * covers: the log's outcome has no word for a newer message's interruption, so that
 * reads as a stop by `other`, which draws nothing. Absent for every other end.
 */
export function loggedStoppedBy(end: TurnEnd): StoppedBy | undefined {
  if (end.cause === 'stopped') return end.stoppedBy ?? 'user';
  if (end.cause === 'interrupted') return 'other';
  return undefined;
}

export interface Blocker {
  id: string;
  kind: BlockerKind;
  /** Set for a blocker the user's message settles; absent for one only its own control settles. */
  message?: MessageEffect;
  /** A short, user-facing line for what the turn is parked on (a hand-off's reason, cut short). */
  label?: string;
  /**
   * It stays open when its turn ends on its own: an approval or a question
   * left open after the turn is a chat waiting on the person (spec/12). A
   * hand-off is the agent's tool call, which is over with the turn.
   */
  outlivesTurn?: boolean;
  /** The branch it belongs to; absent for the chat's active branch. */
  branchId?: string;
  /** Settle the thing the turn is parked on. Must unregister it (directly or by its own settle path). */
  release(cause: ReleaseCause): void;
}

export interface TurnEnd {
  turnId: string | undefined;
  cause: TurnEndCause;
  /** Only with cause `stopped`. */
  stoppedBy?: StoppedBy;
}

/** A message waiting its turn on a side branch. */
export interface QueuedTurn {
  message: string;
  localId: string;
  fork?: ForkRun;
  /** A retry: it waits this long before it runs. */
  retryAfterMs?: number;
}

interface Running<Run> {
  chatId: string;
  branchId?: string;
  abort: AbortController;
  run?: Run;
  turnId?: string;
  stated?: StatedEnd;
}

export function turnKey(chatId: string, branchId?: string): string {
  return branchId === undefined ? chatId : `${chatId}::${branchId}`;
}

/** Blockers of one track: the main track's carry no branch id. */
function ownedBy(branchId: string | undefined): (b: Blocker) => boolean {
  return (b) => b.branchId === branchId;
}

/** Whether a newly stated end replaces the one already stated for the turn. */
function outranks(next: StatedEnd, held: StatedEnd): boolean {
  if (next.cause !== 'stopped') return false;
  if (held.cause === 'interrupted') return true;
  return held.cause === 'stopped' && held.stoppedBy === 'other' && next.stoppedBy === 'user';
}

export class TurnControl<Run = unknown> {
  /** The chat's main-track turn is keyed by its id; a side branch's by id and branch. */
  private readonly running = new Map<string, Running<Run>>();
  private readonly blockerMap = new Map<string, Map<string, Blocker>>();
  /** `chat.stopped` owed for the turn a stop ended, until it is announced once. */
  private readonly announce = new Map<string, TurnEnd>();
  private readonly ended = new Map<string, TurnEnd>();
  /** A user's stop, or a message that cut the turn off, has ended work and no turn has started since. */
  private readonly userEnded = new Map<string, StoppedBy>();
  /** A bare stop, held until the next turn starts: the chat's goal waits for the person. */
  private readonly stopHeld = new Set<string>();

  /** A side branch's own line: it is running from its first turn being taken until nothing is left in it, the turns still waiting in order. */
  private readonly lanes = new Map<string, QueuedTurn[]>();

  constructor(
    private readonly onBlockersChanged: (chatId: string) => void = () => undefined,
    private readonly onLaneChanged: (chatId: string) => void = () => undefined,
  ) {}

  // ---- the running turn ----------------------------------------------------

  /**
   * A turn is accepted and holds the chat (or, with `branchId`, one side
   * branch, which runs alongside the main track and never holds it). Starting
   * a main-track turn ends the hold an earlier stop left. `run` is whatever
   * the caller keeps for the turn, held until it settles.
   */
  begin(chatId: string, abort: AbortController, branchId?: string, run?: Run): void {
    this.running.set(turnKey(chatId, branchId), {
      chatId,
      ...(branchId !== undefined ? { branchId } : {}),
      abort,
      ...(run !== undefined ? { run } : {}),
    });
    if (branchId !== undefined) return;
    this.userEnded.delete(chatId);
    this.stopHeld.delete(chatId);
  }

  /** The id the log knows the running turn by, once it has one. */
  bindTurn(chatId: string, turnId: string, branchId?: string): void {
    const turn = this.running.get(turnKey(chatId, branchId));
    if (turn) turn.turnId = turnId;
  }

  /** What the caller passed to `begin` for the running turn; absent when none runs. */
  runOf(chatId: string, branchId?: string): Run | undefined {
    return this.running.get(turnKey(chatId, branchId))?.run;
  }

  /** A side branch is running while its line is open, even between two of its turns. */
  isRunning(chatId: string, branchId?: string): boolean {
    const key = turnKey(chatId, branchId);
    return this.running.has(key) || this.lanes.has(key);
  }

  /** Whether any side branch of the chat is running. */
  sideTurnRunning(chatId: string): boolean {
    for (const turn of this.running.values()) {
      if (turn.chatId === chatId && turn.branchId !== undefined) return true;
    }
    for (const key of this.lanes.keys()) if (key.startsWith(`${chatId}::`)) return true;
    return false;
  }

  // ---- a side branch's line ------------------------------------------------

  openLane(chatId: string, branchId: string): void {
    this.lanes.set(turnKey(chatId, branchId), []);
    this.onLaneChanged(chatId);
  }

  /** Queue a message behind the running turn of a side branch; says how many wait. */
  enqueue(chatId: string, branchId: string, turn: QueuedTurn): number {
    return this.lanes.get(turnKey(chatId, branchId))!.push(turn);
  }

  /** A turn that failed and will run again goes in front of what waits behind it. */
  requeueFirst(chatId: string, branchId: string, turn: QueuedTurn): void {
    this.lanes.get(turnKey(chatId, branchId))?.unshift(turn);
  }

  nextQueued(chatId: string, branchId: string): QueuedTurn | undefined {
    return this.lanes.get(turnKey(chatId, branchId))?.shift();
  }

  /** The line has nothing left to run. */
  closeLane(chatId: string, branchId: string): void {
    this.lanes.delete(turnKey(chatId, branchId));
    this.onLaneChanged(chatId);
  }

  /** Take what waits on the branch's line, leaving it open. */
  drainQueued(chatId: string, branchId: string): QueuedTurn[] {
    return this.lanes.get(turnKey(chatId, branchId))?.splice(0) ?? [];
  }

  /** The cause stated for the running turn, if one has been. */
  stated(chatId: string, branchId?: string): StatedEnd | undefined {
    return this.running.get(turnKey(chatId, branchId))?.stated;
  }

  /** A person ended this turn (or the last one) by stopping it or interrupting it, and no turn has started since. */
  endedBy(chatId: string): StoppedBy | undefined {
    return this.userEnded.get(chatId);
  }

  /** A bare stop is holding the chat's goal; cleared by the next turn starting. */
  holdsGoal(chatId: string): boolean {
    return this.stopHeld.has(chatId);
  }

  /** The last turn's end, until it is superseded. */
  lastEnd(chatId: string): TurnEnd | undefined {
    return this.ended.get(chatId);
  }

  /**
   * State why the running turn ends and end it: every blocker is released (the
   * turn was ended, so what it was parked on goes with it), then the turn is
   * aborted. A stop by the user is remembered even with no turn running, so it
   * still holds the goal; a stop by anything else does not. The first end stated
   * wins, except that a stop outranks an interruption and the user's stop
   * outranks another's. Returns the turn that was running, if any.
   *
   * Ending a side branch's turn touches only that branch: its blockers, its
   * abort. The goal hold, the announcement and the user-ended mark belong to
   * the main track, which carries the chat's goal and its `chat.stopped`.
   */
  end(chatId: string, stated: StatedEnd, branchId?: string): TurnEnd | undefined {
    const side = branchId !== undefined;
    if (stated.cause === 'stopped' && stated.stoppedBy === 'user' && !side) {
      this.stopHeld.add(chatId);
    }
    const turn = this.running.get(turnKey(chatId, branchId));
    if (!turn) return undefined;
    if (turn.stated === undefined || outranks(stated, turn.stated)) turn.stated = stated;
    const now = turn.stated;
    if (now.cause === 'stopped') {
      if (!side) this.userEnded.set(chatId, now.stoppedBy);
    } else if (now.cause === 'interrupted') {
      if (!side) this.userEnded.set(chatId, 'other');
    }
    const end: TurnEnd = {
      turnId: turn.turnId,
      cause: now.cause,
      ...(now.cause === 'stopped' ? { stoppedBy: now.stoppedBy } : {}),
    };
    if (now.cause !== 'failed' && !side) this.announce.set(chatId, end);
    // Released before the abort, so the abort is what the settling run reports
    // rather than a tool call resuming past it.
    this.releaseWhere(chatId, ownedBy(branchId), now.cause);
    turn.abort.abort();
    return end;
  }

  /**
   * The run is over: it closed as `natural` unless a cause was stated, in which
   * case that cause is what happened. What the turn was parked on that does not
   * outlive it is let go. Returns the end the log records.
   */
  settle(
    chatId: string,
    natural: Exclude<TurnEndCause, 'stopped' | 'interrupted'>,
    branchId?: string,
  ): TurnEnd {
    const key = turnKey(chatId, branchId);
    const turn = this.running.get(key);
    const stated = turn?.stated;
    const end: TurnEnd = {
      turnId: turn?.turnId,
      cause: stated?.cause ?? natural,
      ...(stated?.cause === 'stopped' ? { stoppedBy: stated.stoppedBy } : {}),
    };
    const own = ownedBy(branchId);
    this.releaseWhere(chatId, (b) => own(b) && b.outlivesTurn !== true, 'ended');
    this.running.delete(key);
    if (branchId === undefined) this.ended.set(chatId, end);
    return end;
  }

  /** A turn that never got as far as running (it threw while starting): give the chat back. */
  abandon(chatId: string, branchId?: string): void {
    this.running.delete(turnKey(chatId, branchId));
  }

  /** The stop that ended the last turn, once: for `chat.stopped`. */
  takeAnnouncement(chatId: string): TurnEnd | undefined {
    const end = this.announce.get(chatId);
    this.announce.delete(chatId);
    return end;
  }

  // ---- what a turn is parked on --------------------------------------------

  /** Register a blocker. Returns its unregister, for the path that settles it itself. */
  register(chatId: string, blocker: Blocker): () => void {
    let held = this.blockerMap.get(chatId);
    if (!held) {
      held = new Map();
      this.blockerMap.set(chatId, held);
    }
    held.set(blocker.id, blocker);
    this.onBlockersChanged(chatId);
    return () => this.unregister(chatId, blocker.id);
  }

  unregister(chatId: string, id: string): void {
    const held = this.blockerMap.get(chatId);
    if (!held?.delete(id)) return;
    if (held.size === 0) this.blockerMap.delete(chatId);
    this.onBlockersChanged(chatId);
  }

  blockers(chatId: string): readonly Blocker[] {
    return [...(this.blockerMap.get(chatId)?.values() ?? [])];
  }

  /**
   * A person's message arrived: settle every blocker a message answers or
   * cancels (optionally only those `match` accepts, for one branch). Returns how many.
   */
  releaseForMessage(chatId: string, match: (b: Blocker) => boolean = () => true): number {
    return this.releaseWhere(chatId, (b) => b.message !== undefined && match(b), 'message');
  }

  private releaseWhere(chatId: string, pick: (b: Blocker) => boolean, cause: ReleaseCause): number {
    // Snapshot: a release unregisters from the map being walked.
    const picked = this.blockers(chatId).filter(pick);
    for (const b of picked) b.release(cause);
    return picked.length;
  }

  /** The chat is gone (deleted): nothing of it is remembered. */
  forget(chatId: string): void {
    for (const [key, turn] of this.running) if (turn.chatId === chatId) this.running.delete(key);
    for (const key of this.lanes.keys()) if (key.startsWith(`${chatId}::`)) this.lanes.delete(key);
    this.blockerMap.delete(chatId);
    this.announce.delete(chatId);
    this.ended.delete(chatId);
    this.userEnded.delete(chatId);
    this.stopHeld.delete(chatId);
  }
}
