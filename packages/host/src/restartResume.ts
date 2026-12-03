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
import type { WireEvent } from '@patch/wire';
import { listTurnDirs, retireTurn, survivingTurn, turnDirFor } from './durableTurn.js';
import type { DurableTurnConfig } from './durableTurn.js';
import type { ChatMeta, MetaStore } from './meta.js';
import { clearAllPendingDecisions, readPendingDecisions } from './pendingDecisions.js';

export type PendingTurn = NonNullable<ChatMeta['pendingTurns']>[number];

export interface OwedTurnPlace {
  /** The chat's log holds the turn open: the restart really cut it off. */
  cutOff: boolean;
}

export interface RestartResumeHost {
  readonly logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  readonly durableTurns: DurableTurnConfig | undefined;
  readonly metaStore: Pick<MetaStore, 'update' | 'pathFor'>;
  now(): number;
  emit(event: WireEvent): void;
  /** A turn parked on credit stays parked, as before the restart. */
  restoreCreditPark(chatId: string, turn: PendingTurn): void;
  /** The turn's runner survived: send it on verbatim; the turn reattaches by its id. */
  reattachOwedTurn(chatId: string, turn: PendingTurn, localId: string): void;
  /** The turn is owed and was not reattached (its runner is gone, or it never had one). */
  owedTurnNotReattached(
    chatId: string,
    turn: PendingTurn,
    localId: string,
    at: OwedTurnPlace,
  ): void;
  /** This host is already running (or about to run) a turn for the chat. */
  turnUnderway(chatId: string): boolean;
  /** The chat's log holds a turn the previous process never ended. */
  hasOpenTurn(chatId: string): boolean;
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
  retireLeftovers: boolean,
): Set<string> {
  const reattached = new Set<string>();
  const config = host.durableTurns;
  const unclaimed = new Set(config ? listTurnDirs(config) : []);
  try {
    for (const m of metas) resumeChat(host, m, unclaimed, reattached);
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
    // A turn this host has already started on the chat replaced the dead one's
    // directory with its own: what is on disk now is live, not left over.
    if (host.turnUnderway(chatId)) continue;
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
  unclaimed: Set<string>,
  reattached: Set<string>,
): void {
  // The host owes a chat at most one turn: the one that was running, or parked, or accepted
  // and not yet started. A turn the log holds open that nothing owes is closed as Interrupted
  // by the caller.
  const recorded = m.pendingTurns ?? [];
  const turn = recorded[0];
  if (!turn) return;
  if (recorded.length > 1) {
    host.logger.error(
      { chatId: m.chatId, dropped: recorded.length - 1 },
      'resume: more than one owed turn was recorded; only the first is kept',
    );
  }
  if (turn.waitingFor === 'credit') {
    host.restoreCreditPark(m.chatId, turn);
    host.logger.info(
      { chatId: m.chatId },
      'resume: credit-blocked turn remains parked; restart did not interrupt it',
    );
    return;
  }
  if (m.status === 'deleted') {
    clearOwed(host, m.chatId);
    host.logger.info(
      { chatId: m.chatId },
      'resume: chat was deleted while running; dropping its interrupted turn',
    );
    return;
  }

  // The turn may still be running under its runner. Then it is carried on, not
  // cut off, and the one id on its owed record and its directory says so.
  let reattach = false;
  if (host.durableTurns && turn.localId !== undefined && turn.waitingFor !== 'retry') {
    try {
      const survivor = survivingTurn(host.durableTurns, m.chatId, turn.localId);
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
  // exactly as it is. Otherwise the marker is cleared BEFORE re-sending: the
  // resumed turn re-persists itself as it starts, so a second interruption is
  // still caught, while a turn that takes the host down is not retried forever.
  if (!reattach) clearOwed(host, m.chatId);
  host.logger.info({ chatId: m.chatId }, 'resume: carrying on the turn the previous host owed');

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

  const localId = turn.localId ?? randomUUID();
  if (reattach) host.reattachOwedTurn(m.chatId, turn, localId);
  else
    host.owedTurnNotReattached(m.chatId, turn, localId, {
      cutOff: turn.waitingFor !== 'retry' && host.hasOpenTurn(m.chatId),
    });
}
