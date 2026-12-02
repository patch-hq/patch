// Restart resume (spec/02 § Turns outlive the host).
//
// A host restart must look like a blip. Turns run under their own runners, so
// the new host finds what the previous one left and carries it on: it matches
// each owed turn in `meta.pendingTurns` to the turn directory with the same id,
// reattaches the ones whose runner survived, and retires every directory no owed
// turn claims. What to SAY to the provider for an owed turn that did not survive
// is not decided here: `RestartResumeHost.owedTurnNotReattached` is the one hook.

import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import type { TurnOutcome, WireEvent } from '@patch/wire';
import { listTurnDirs, retireTurn, survivingTurn, turnDirFor } from './durableTurn.js';
import type { DurableTurnConfig } from './durableTurn.js';
import type { ChatMeta, MetaStore } from './meta.js';
import { clearAllPendingDecisions, readPendingDecisions } from './pendingDecisions.js';

export type PendingTurn = NonNullable<ChatMeta['pendingTurns']>[number];

export interface OwedTurnPlace {
  /** Position in the chat's owed list; 0 is the turn that was running. */
  index: number;
  /** The chat's log shows nothing settled the head: the restart really cut it off. */
  cutOff: boolean;
}

export interface RestartResumeHost {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly metaStore: Pick<MetaStore, 'update' | 'pathFor'>;
  now(): number;
  emit(event: WireEvent): void;
  /** A turn parked on credit stays parked, with the queue behind it, as before the restart. */
  restoreCreditPark(chatId: string, recorded: PendingTurn[]): void;
  /** The turn's runner survived: send it on verbatim; the turn reattaches by its id. */
  reattachOwedTurn(chatId: string, turn: PendingTurn, localId: string, index: number): void;
  /** The turn is owed and was not reattached (its runner is gone, or it never had one). */
  owedTurnNotReattached(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    at: OwedTurnPlace,
  ): void;
  /** The chat's log holds a turn started under this id (a message accepted but never started is in no log). */
  turnWasLogged(chatId: string, localId: string): boolean;
  /** The chat's log shows a turn the previous process never ended, and no owed record names it. */
  cutOffWithoutOwedTurn(chatId: string): void;
}

export interface ResumeFacts {
  lastTurnOutcomeByChatId: Map<string, TurnOutcome | null>;
  lastTurnLocalIdByChatId: Map<string, string | undefined>;
}

/**
 * Put back every turn the previous host owed, and return the chats whose turn
 * is carried on by its surviving runner (their open turn in the log stays open).
 * With `retireLeftovers`, also end
 * every turn directory no loaded chat's owed turn claims; a chat opened on
 * demand claims only its own turn, and the directories left over belong to
 * chats it knows nothing about.
 */
export function resumeAfterRestart(
  host: RestartResumeHost,
  metas: ChatMeta[],
  facts: ResumeFacts,
  retireLeftovers: boolean,
): Set<string> {
  const reattached = new Set<string>();
  const config = host.durableTurns;
  const unclaimed = new Set(config ? listTurnDirs(config) : []);
  try {
    for (const m of metas) resumeChat(host, m, facts, unclaimed, reattached);
  } finally {
    if (retireLeftovers && config) retireOrphans(host, config, unclaimed);
  }
  return reattached;
}

function retireOrphans(
  host: RestartResumeHost,
  config: DurableTurnConfig,
  orphans: Set<string>,
): void {
  for (const chatId of orphans) {
    host.logger.warn(
      { chatId },
      'resume: a durable turn on disk belongs to no owed turn; ending it',
    );
    // One unreadable folder must not stop the rest being retired.
    try {
      retireTurn(turnDirFor(config, chatId));
    } catch (err) {
      host.logger.error(
        { chatId, dir: turnDirFor(config, chatId), err },
        'resume: could not retire a leftover durable turn (unreadable turn files); it is left on disk',
      );
    }
  }
}

function clearOwed(host: RestartResumeHost, chatId: string): void {
  host.metaStore.update(chatId, (meta) => ({ ...meta, pendingTurns: [], updatedAt: host.now() }));
}

function resumeChat(
  host: RestartResumeHost,
  m: ChatMeta,
  facts: ResumeFacts,
  unclaimed: Set<string>,
  reattached: Set<string>,
): void {
  const recorded = m.pendingTurns;
  if (!recorded || recorded.length === 0) {
    // The one detector of a cut-off turn nothing owes: the log's unended turn.
    if (facts.lastTurnOutcomeByChatId.get(m.chatId) === 'interrupted' && m.status !== 'deleted') {
      host.cutOffWithoutOwedTurn(m.chatId);
    }
    return;
  }
  const head = recorded[0];
  const waitingHead = head?.waitingFor;
  if (waitingHead === 'credit') {
    host.restoreCreditPark(m.chatId, recorded);
    host.logger.info(
      { chatId: m.chatId, turns: recorded.length },
      'resume: credit-blocked turn remains parked; restart did not interrupt it',
    );
    return;
  }
  const outcome = facts.lastTurnOutcomeByChatId.get(m.chatId);
  // A turn parked for a transient-error retry (`waitingFor: 'retry'`) is owed
  // like one cut off mid-query. A hold written without a reason whose attempt
  // the log shows as `failed` is a legacy park: the restart did not interrupt it.
  if (waitingHead === undefined && outcome === 'failed') {
    clearOwed(host, m.chatId);
    host.logger.info(
      { chatId: m.chatId },
      'resume: legacy failed turn left failed; restart did not interrupt it',
    );
    return;
  }
  if (m.status === 'deleted') {
    clearOwed(host, m.chatId);
    host.logger.info(
      { chatId: m.chatId, turns: recorded.length },
      'resume: chat was deleted while running; dropping its interrupted turns',
    );
    return;
  }

  // The log showing `completed`/`stopped` makes the head a stale record only
  // when the head IS the turn that settled (meta.json's clearing rewrite lost a
  // race with the log's turn.end). When the rewrite won and a later crash caught
  // the chat between that turn and the one queued behind it, the head is the
  // queued turn and is still owed. No recorded id for the settled turn: read it
  // as the stale head.
  const settledLocalId = facts.lastTurnLocalIdByChatId.get(m.chatId);
  const settledTerminally = outcome === 'completed' || outcome === 'stopped';
  const headAlreadySettled =
    settledTerminally && (settledLocalId === undefined || head?.localId === settledLocalId);
  const pending = headAlreadySettled ? recorded.slice(1) : recorded;
  if (headAlreadySettled) {
    host.logger.info(
      { chatId: m.chatId, outcome },
      'resume: the recorded head turn already settled per the chat log; dropping the stale resend',
    );
  }

  // The head turn may still be running under its runner. Then it is carried on,
  // not cut off, and the one id on its owed record and its directory says so.
  const owedHead = pending[0];
  let reattach = false;
  if (
    host.durableTurns &&
    owedHead?.localId !== undefined &&
    !headAlreadySettled &&
    waitingHead !== 'retry'
  ) {
    try {
      const survivor = survivingTurn(host.durableTurns, m.chatId, owedHead.localId);
      if (survivor) {
        unclaimed.delete(m.chatId);
        reattach = true;
        reattached.add(m.chatId);
        host.logger.info(
          { chatId: m.chatId, state: survivor.state },
          'resume: the turn survived the restart; reattaching to it',
        );
      } else {
        host.logger.warn(
          { chatId: m.chatId },
          'resume: the durable turn on disk is not this turn (runner gone or another turn); it was cut off',
        );
      }
    } catch (err) {
      // A corrupt turn file: this turn is treated as cut off, and the folder
      // stays unclaimed so it still gets a retire attempt.
      host.logger.error(
        { chatId: m.chatId, dir: turnDirFor(host.durableTurns, m.chatId), err },
        'resume: the durable turn folder is unreadable; treating the turn as cut off',
      );
    }
  }

  // A reattached turn is still owed under the same record, so the record is left
  // exactly as it is. Otherwise the marker is cleared BEFORE re-sending: each
  // resumed turn re-persists itself as it starts, so a second interruption is
  // still caught, while a turn that takes the host down is not retried forever.
  if (!reattach) clearOwed(host, m.chatId);
  if (pending.length === 0) return;
  host.logger.info(
    { chatId: m.chatId, turns: pending.length },
    'resume: re-sending turns interrupted by the previous host',
  );

  // A question or permission the cut-off turn was blocked on died with its
  // process (spec/12 § Continue): clear the record and tell the server it is
  // resolved, so the chat does not read "waiting on you" for a request nobody can answer.
  const chatDir = dirname(host.metaStore.pathFor(m.chatId));
  for (const rec of readPendingDecisions(chatDir)) {
    host.emit({
      type: 'chat.permission_response',
      chatId: m.chatId,
      requestId: rec.requestId,
      approve: false,
      decision: 'deny',
    });
  }
  clearAllPendingDecisions(chatDir);

  // Issued in one synchronous pass: a resend sets the chat's pump guard before
  // its first await, so the later turns queue behind the first, in order.
  // Cut off means the log shows a turn the dead host never ended; a message it accepted but
  // had not started was never cut off, only owed.
  const cutOff =
    !settledTerminally &&
    waitingHead !== 'retry' &&
    !reattach &&
    (owedHead?.localId === undefined || host.turnWasLogged(m.chatId, owedHead.localId));
  for (const [index, turn] of pending.entries()) {
    const localId = turn.localId ?? randomUUID();
    if (reattach) host.reattachOwedTurn(m.chatId, turn, localId, index);
    else
      host.owedTurnNotReattached(m.chatId, turn, localId, { index, cutOff: index === 0 && cutOff });
  }
}
