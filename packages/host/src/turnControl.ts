// The one owner of how a running turn ends and of what it is parked on
// (spec/02 § Turn control).
//
// A turn can be held by things that are not the model: an approval, the agent's
// own question, a browser hand-off the user has to finish. Each registers here
// as a blocker with the way to release it. A turn ends for a stated cause —
// the user stopped it, a newer message interrupted it, it failed, it was cut
// off, it completed — and that cause, never the way the stream happened to
// close, is what the log, the goal and `chat.stopped` report. Ending a turn
// releases what it was parked on, in this one place.

import type { TurnEndCause, TurnOutcome } from '@patch/wire';

export type { TurnEndCause };

export type BlockerKind = 'permission' | 'question' | 'handoff';

/** The causes a caller can state to end a running turn: the rest are only ever how the run itself closed. */
export type StatedCause = 'stopped' | 'interrupted' | 'failed';

/**
 * Who ends a turn. Only `user` (the surface user's own Stop button) is a stop the
 * surfaces say so about; `message` (a newer message cuts the turn off) and `other`
 * (a manager, agent, CLI or loop-guard stop, an archive) end it just the same but
 * state `interrupted`, which no surface draws a line for.
 */
export type StopActor = 'user' | 'message' | 'other';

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

/** `'other'` on the log record of a turn a person's Stop button did not end (a newer message, an agent, the CLI). */
export function endedBy(cause: TurnEndCause): 'other' | undefined {
  return cause === 'interrupted' ? 'other' : undefined;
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
}

interface Running {
  chatId: string;
  branchId?: string;
  abort: AbortController;
  turnId?: string;
  stated?: StatedCause;
}

function turnKey(chatId: string, branchId?: string): string {
  return branchId === undefined ? chatId : `${chatId}::${branchId}`;
}

/** Blockers of one track: the main track's carry no branch id. */
function ownedBy(branchId: string | undefined): (b: Blocker) => boolean {
  return (b) => b.branchId === branchId;
}

export class TurnControl {
  /** The chat's main-track turn is keyed by its id; a side branch's by id and branch. */
  private readonly running = new Map<string, Running>();
  private readonly blockerMap = new Map<string, Map<string, Blocker>>();
  /** `chat.stopped` owed for the turn a stop ended, until it is announced once. */
  private readonly announce = new Map<string, TurnEnd>();
  private readonly ended = new Map<string, TurnEnd>();
  /** A user's stop, or a message that cut the turn off, has ended work and no turn has started since. */
  private readonly userEnded = new Set<string>();
  /** A bare stop, held until the next turn starts: the chat's goal waits for the person. */
  private readonly stopHeld = new Set<string>();

  constructor(private readonly onBlockersChanged: (chatId: string) => void = () => undefined) {}

  // ---- the running turn ----------------------------------------------------

  /**
   * A turn is accepted and holds the chat (or, with `branchId`, one side
   * branch, which runs alongside the main track and never holds it). Starting
   * a main-track turn ends the hold an earlier stop left.
   */
  begin(chatId: string, abort: AbortController, branchId?: string): void {
    this.running.set(turnKey(chatId, branchId), {
      chatId,
      ...(branchId !== undefined ? { branchId } : {}),
      abort,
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

  isRunning(chatId: string, branchId?: string): boolean {
    return this.running.has(turnKey(chatId, branchId));
  }

  /** Whether any side branch of the chat has a turn running. */
  sideTurnRunning(chatId: string): boolean {
    for (const turn of this.running.values()) {
      if (turn.chatId === chatId && turn.branchId !== undefined) return true;
    }
    return false;
  }

  /** The cause stated for the running turn, if one has been. */
  stated(chatId: string, branchId?: string): StatedCause | undefined {
    return this.running.get(turnKey(chatId, branchId))?.stated;
  }

  /** A person ended this turn (or the last one) by stopping it or interrupting it, and no turn has started since. */
  wasUserEnded(chatId: string): boolean {
    return this.userEnded.has(chatId);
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
   * user stopped the turn, so what it was parked on goes with it), then the
   * turn is aborted. A stop is remembered even with no turn running, so it
   * still holds the goal. The first cause stated wins, except that a stop
   * outranks an interruption. Returns the turn that was running, if any.
   *
   * Ending a side branch's turn touches only that branch: its blockers, its
   * abort. The goal hold, the announcement and the user-ended mark belong to
   * the main track, which carries the chat's goal and its `chat.stopped`.
   */
  end(chatId: string, cause: StatedCause, branchId?: string): TurnEnd | undefined {
    const side = branchId !== undefined;
    if (cause === 'stopped' && !side) this.stopHeld.add(chatId);
    const turn = this.running.get(turnKey(chatId, branchId));
    if (!turn) return undefined;
    if (turn.stated === undefined || (cause === 'stopped' && turn.stated === 'interrupted')) {
      turn.stated = cause;
    }
    if (cause !== 'failed' && !side) this.userEnded.add(chatId);
    const stated = turn.stated;
    const end: TurnEnd = { turnId: turn.turnId, cause: stated };
    if (stated !== 'failed' && !side) this.announce.set(chatId, end);
    // Released before the abort, so the abort is what the settling run reports
    // rather than a tool call resuming past it.
    this.releaseWhere(chatId, ownedBy(branchId), stated);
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
    const cause: TurnEndCause = turn?.stated ?? natural;
    const end: TurnEnd = { turnId: turn?.turnId, cause };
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
    this.blockerMap.delete(chatId);
    this.announce.delete(chatId);
    this.ended.delete(chatId);
    this.userEnded.delete(chatId);
    this.stopHeld.delete(chatId);
  }
}
