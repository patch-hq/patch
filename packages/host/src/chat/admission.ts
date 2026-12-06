import type { WireEvent } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import type { ChatLog } from '../chatLog.js';
import type { OwedTurns } from '../owedTurn.js';
import type { PendingTurn } from '../restartResume.js';
import type { SendInputOptions } from '../sendOptions.js';
import { sendOptionsToChatInput } from '../sendOptions.js';
import type { TurnControl } from '../turnControl.js';
import type { Delegates } from './delegates.js';
import type { HostFacts } from './hostFacts.js';
import type { ChatHostCore } from './hostCore.js';
import type { ChatLifecycle } from './lifecycle.js';
import type { ParkRegistry } from './park.js';
import { isPersonsMessage } from './turnRequest.js';

export interface AdmissionHost extends ChatHostCore {
  readonly hostId: string;
  readonly chatLog: ChatLog;
  readonly owed: Pick<OwedTurns, 'parkedOnCredit' | 'accept'>;
  readonly parks: Pick<ParkRegistry, 'newTry'>;
  readonly delegates: Pick<Delegates, 'isDelegate'>;
  readonly lifecycle: Pick<ChatLifecycle, 'userTurnAccepted'>;
  readonly hostFacts: Pick<HostFacts, 'emit'>;
  readonly turnControl: Pick<TurnControl<unknown>, 'releaseForMessage'>;
  readonly pumping: ReadonlySet<string>;
  readonly runningTurn: ReadonlyMap<string, PendingTurn>;
  /** The chat is being recovered after a restart, so a turn cannot start yet. */
  awaitingRecovery(chatId: string): boolean;
  /** Put an event on the wire for the server. */
  emit(event: WireEvent): void;
  sendInput(req: SendInputOptions): Promise<void>;
}

/** Whether a message is taken now, sent back to the server's queue, or recognised as one already held. */
export class Admission {
  /** Chats whose first turn is a fork's, sent back while the chat was busy. */
  readonly forkWaiting = new Set<string>();
  /** Chats that sent a turn back during the current pump. */
  readonly sentBack = new Set<string>();
  private readonly seenLocalIds = new Map<string, Set<string>>();
  private readonly acceptWaiters = new Map<string, () => void>();

  constructor(private readonly host: AdmissionHost) {}

  forget(chatId: string): void {
    this.seenLocalIds.delete(chatId);
  }

  /**
   * A turn reaching a host that cannot start it now goes back to the server's
   * queue, which holds the one list of what waits (spec/04 § Message queueing);
   * it comes again when the chat is free. Decided before anything of the turn is
   * taken, so it arrives whole. Says whether it went back, and whether it also
   * answered a question that must now be stopped.
   */
  sendBack(req: SendInputOptions): false | 'sent' | 'and-stop' {
    const { host } = this;
    if (req.own === true || req.deliver !== undefined) return false;
    const { chatId } = req;
    // A subagent is the host's own: the server holds nothing for it.
    if (host.delegates.isDelegate(chatId)) return false;
    const target = host.events.branchIdFor(chatId);
    const activeBranchId = host.metaStore.read(chatId)?.activeBranchId ?? target;
    // A message for another branch runs on that branch's own pump.
    if (req.branchId !== undefined && req.branchId !== activeBranchId) return false;
    // spec/02 § Questions are not approvals: a person's message while the agent's question or a
    // browser hand-off is open answers or cancels it. A wake, job, hook or goal resubmit does not.
    const cancelled = isPersonsMessage(req)
      ? host.turnControl.releaseForMessage(
          chatId,
          // A message to one branch must not cancel what another is parked on.
          (b) => (b.branchId ?? activeBranchId) === target,
        )
      : 0;
    const busy =
      host.pumping.has(chatId) || host.owed.parkedOnCredit(chatId) || host.awaitingRecovery(chatId);
    // A duplicate of a turn already taken is answered by `admit`, not sent back.
    if (!busy || this.seen(chatId).has(req.localId)) return false;
    if (req.fork) this.forkWaiting.add(chatId);
    this.sentBack.add(chatId);
    host.emit({
      type: 'host.queue_input',
      hostId: host.hostId,
      event: sendOptionsToChatInput(req),
    });
    this.acceptWaiters.get(this.key(chatId, req.localId))?.();
    return cancelled > 0 ? 'and-stop' : 'sent';
  }

  /** Take the message into the chat, or say it must not run (a duplicate, or an owed turn already running). */
  admit(req: SendInputOptions, state: ChatState): boolean {
    const { host } = this;
    const { chatId, localId } = req;
    const seen = this.seen(chatId);
    if (req.own === true) {
      if (host.runningTurn.get(chatId)?.localId === localId) {
        host.logger.info({ chatId, localId }, 'owed turn already running: not run a second time');
        return false;
      }
    } else if (seen.has(localId)) {
      // spec/12 § Guaranteed input delivery: a repeat of a held id is a redelivery (a retry, a
      // reconnect flush, the server's re-send). Re-ack so the sender retires it; never run it again.
      this.ack(chatId, localId);
      host.logger.info({ chatId, localId }, 'duplicate localId, re-acked without re-running');
      return false;
    }
    seen.add(localId);
    // spec/14 § Sidebar ordering: a person's message moves the chat's row when accepted.
    if (req.fromUser === true) {
      // A new message is a new try, with the whole retry ladder.
      host.parks.newTry(chatId);
      state.lastUserActivity = host.now();
      host.metaStore.update(chatId, (m) => ({ ...m, lastUserActivity: state.lastUserActivity }));
    }
    // The surface's live per-chat OFF set applies to this turn and any queued behind it.
    state.disabledTools = req.disabledTools;
    // The facts go before the ack so the server never reads the chat idle between the ack and the turn.
    if (!host.pumping.has(chatId)) host.owed.accept(chatId);
    host.hostFacts.emit(chatId);
    this.ack(chatId, localId);
    // The status summary and closing text describe the turn that just settled; a new message makes
    // them stale. A declared status is cleared only by a person: a machine turn proves nobody saw it.
    if (req.origin !== 'machine') host.lifecycle.userTurnAccepted(chatId, state);
    state.turnSummary = null;
    if (
      (state.statusSummary !== null || state.statusKind !== null) &&
      state.declaredStatus === null
    ) {
      state.statusSummary = null;
      state.statusKind = null;
      host.emitState(chatId);
    }
    return true;
  }

  /**
   * `sendInput`, for a caller that wants to know the message was taken, not that
   * the turn it started is over. Rejects if it is refused first (an unknown chat,
   * a chat that is moving). How the turn ends is the chat's to say.
   */
  async submitInput(req: SendInputOptions): Promise<void> {
    await this.untilAccepted(req.chatId, req.localId, () => this.host.sendInput(req));
  }

  /** Run `start` and resolve once `localId` is accepted, or the call ends first (a refusal). */
  async untilAccepted(chatId: string, localId: string, start: () => Promise<void>): Promise<void> {
    const key = this.key(chatId, localId);
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => (accept = resolve));
    this.acceptWaiters.set(key, accept);
    const run = start();
    // After acceptance a failed run is the chat's own error, not an unhandled rejection here.
    run.catch((err: unknown) => {
      this.host.logger.warn(
        { chatId, err: err instanceof Error ? err.message : String(err) },
        'untilAccepted: the turn it started failed',
      );
    });
    try {
      await Promise.race([accepted, run]);
    } finally {
      this.acceptWaiters.delete(key);
    }
  }

  private ack(chatId: string, localId: string): void {
    this.host.events.emit({ type: 'chat.input_ack', chatId, localId });
    this.acceptWaiters.get(this.key(chatId, localId))?.();
  }

  private key(chatId: string, localId: string): string {
    return `${chatId}\u0000${localId}`;
  }

  /** Every localId the chat holds a turn under: its history log and what it owes, read once from disk. */
  private seen(chatId: string): Set<string> {
    let seen = this.seenLocalIds.get(chatId);
    if (!seen) {
      const owedId = this.host.metaStore.read(chatId)?.pendingTurn?.localId;
      seen = new Set([
        ...this.host.chatLog.localIds(chatId),
        ...(owedId === undefined ? [] : [owedId]),
      ]);
      this.seenLocalIds.set(chatId, seen);
    }
    return seen;
  }
}
