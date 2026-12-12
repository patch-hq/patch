import type { ChatState } from '../chatState.js';
import { sendOptionsToChatInput, type SendInputOptions } from '../sendOptions.js';
import type { ChatPart } from './context.js';
import { isPersonsMessage } from './turnRequest.js';

export type AdmissionHost = ChatPart<
  | 'chatLog'
  | 'delegates'
  | 'hostFacts'
  | 'lifecycle'
  | 'pending'
  | 'recovery'
  | 'parks'
  | 'turnControl'
  | 'startup'
  | 'pump',
  'hostId' | 'emit'
>;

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
   * spec/02 § Questions are not approvals: a person's message answers or cancels what the turn is parked on. A
   * wake, job or hook does not. How many it released, or undefined where the message is not the chat's own to answer.
   */
  answerQuestions(req: SendInputOptions): number | undefined {
    const { host } = this;
    if (req.own === true) return undefined;
    const { chatId } = req;
    if (host.delegates.isDelegate(chatId)) return undefined;
    const target = host.events.branchIdFor(chatId);
    const activeBranchId = host.metaStore.read(chatId)?.activeBranchId ?? target;
    if (req.branchId !== undefined && req.branchId !== activeBranchId) return undefined;
    return isPersonsMessage(req)
      ? host.turnControl.releaseForMessage(
          chatId,
          // A message to one branch must not cancel what another is parked on.
          (b) => (b.branchId ?? activeBranchId) === target,
        )
      : 0;
  }

  /**
   * A turn reaching a host that cannot start it now goes back to the server's queue (spec/04 § Message queueing) before anything of it is
   * taken. Says whether it went back, and whether it also answered a question that must now be stopped.
   */
  sendBack(req: SendInputOptions, viaSession: boolean): false | 'sent' | 'and-stop' {
    const { host } = this;
    if (req.deliver !== undefined) return false;
    const cancelled = this.answerQuestions(req);
    if (cancelled === undefined) return false;
    const { chatId } = req;
    // A chat on a session takes a message straight in; it is held by the server only while a credit park or a recovery waits.
    const busy =
      (!viaSession && host.pump.pumping.has(chatId)) ||
      host.recovery.parked(chatId) !== undefined ||
      host.startup.awaitingRecovery.has(chatId);
    if (!busy || this.seen(chatId).has(req.localId)) return false;
    if (req.fork) this.forkWaiting.add(chatId);
    this.sentBack.add(chatId);
    host.pending.holdQueue(chatId);
    host.opts.emit({
      type: 'host.queue_input',
      hostId: host.opts.hostId,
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
      if (host.pump.runningTurn.get(chatId)?.localId === localId) {
        host.logger.info({ chatId, localId }, 'owed turn already running: not run a second time');
        return false;
      }
    } else if (seen.has(localId)) {
      this.redelivered(chatId, localId);
      return false;
    }
    seen.add(localId);
    this.accepted(req, state);
    return true;
  }

  /** spec/12 § Guaranteed input delivery: a repeat of a held id is a redelivery: re-ack it, never run it again. */
  redelivered(chatId: string, localId: string): void {
    this.ack(chatId, localId);
    this.host.logger.info({ chatId, localId }, 'duplicate localId, re-acked without re-running');
  }

  /** What taking a message into the chat changes, once it is held for certain. */
  accepted(req: SendInputOptions, state: ChatState): void {
    const { host } = this;
    const { chatId, localId } = req;
    if (req.fromUser === true) {
      state.lastUserActivity = host.now();
      host.metaStore.update(chatId, (m) => ({ ...m, lastUserActivity: state.lastUserActivity }));
    }
    state.disabledTools = req.disabledTools;
    // The facts go before the ack so the server never reads the chat idle between the ack and the turn.
    if (!host.pump.pumping.has(chatId)) host.recovery.accept(chatId);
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
  }

  /** `sendInput`, resolving once the message is accepted rather than when its turn ends; rejects if refused first. */
  async submitInput(req: SendInputOptions): Promise<void> {
    await this.untilAccepted(req.chatId, req.localId, () => this.host.pump.sendInput(req));
  }

  /** Run `start` and resolve once `localId` is accepted, or the call ends first (a refusal). */
  async untilAccepted(chatId: string, localId: string, start: () => Promise<void>): Promise<void> {
    const key = this.key(chatId, localId);
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => (accept = resolve));
    this.acceptWaiters.set(key, accept);
    const run = start();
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

  /** Every localId the chat holds a turn under: its history log and what it owes. */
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
