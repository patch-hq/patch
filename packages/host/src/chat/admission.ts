import type { ChatState } from '../chatState.js';
import type { SendInputOptions } from '../sendOptions.js';
import type { ChatPart } from './context.js';
import { isPersonsMessage } from './turnRequest.js';

export type AdmissionHost = ChatPart<
  | 'chatLog'
  | 'decisions'
  | 'delegates'
  | 'hostFacts'
  | 'lifecycle'
  | 'turnControl'
  | 'startup'
  | 'intake',
  'hostId' | 'emit'
>;

/** Acknowledging a message, and recognising one already held. */
export class Admission {
  private readonly acceptWaiters = new Map<string, () => void>();

  constructor(private readonly host: AdmissionHost) {}

  /**
   * spec/02 § Questions are not approvals: a person's message answers or cancels what the turn is parked on. A
   * wake, job or hook does not. How many it released, or undefined where the message is not the chat's own to answer.
   */
  answerQuestions(req: SendInputOptions): number | undefined {
    const { host } = this;
    if (req.own === true || req.answersCard === true) return undefined;
    const { chatId } = req;
    if (host.delegates.isDelegate(chatId)) return undefined;
    const activeBranchId = host.events.branchIdFor(chatId);
    if (req.branchId !== undefined && req.branchId !== activeBranchId) return undefined;
    return isPersonsMessage(req)
      ? host.turnControl.releaseForMessage(
          chatId,
          // A message to one branch must not cancel what another is parked on.
          (b) => (b.branchId ?? activeBranchId) === activeBranchId,
        )
      : 0;
  }

  /** spec/12 § Guaranteed input delivery: a repeat of a held id is a redelivery: re-ack it, never run it again. */
  redelivered(chatId: string, localId: string): void {
    this.ack(chatId, localId);
    this.host.logger.info({ chatId, localId }, 'duplicate localId, re-acked without re-running');
  }

  /**
   * The chat's switched-off tools change only by a list on a person's message (spec/02 § Tools
   * switched off). A message that carries none leaves them as they are.
   */
  takeDisabledTools(req: SendInputOptions, state: ChatState): void {
    if (req.disabledTools === undefined || !isPersonsMessage(req) || req.from !== undefined) return;
    const next = [...new Set(req.disabledTools)].sort();
    const now = [...(state.disabledTools ?? [])].sort();
    if (next.length === now.length && next.every((name, i) => name === now[i])) return;
    state.disabledTools = next.length > 0 ? next : undefined;
    this.host.metaStore.update(req.chatId, (m) => ({ ...m, disabledTools: state.disabledTools }));
    this.host.emitState(req.chatId);
  }

  /** What taking a message into the chat changes, once it is held for certain. */
  accepted(req: SendInputOptions, state: ChatState): void {
    const { host } = this;
    const { chatId, localId } = req;
    if (req.fromUser === true) {
      state.lastUserActivity = host.now();
      host.metaStore.update(chatId, (m) => ({ ...m, lastUserActivity: state.lastUserActivity }));
    }
    this.takeDisabledTools(req, state);
    if (req.source?.kind === 'pad') host.decisions.settlePad(chatId, req.source.padId);
    // The facts go before the ack so the server never reads the chat idle between the ack and the turn.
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
    await this.untilAccepted(req.chatId, req.localId, () => this.host.intake.sendInput(req));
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

  /** The message is written down: the server is told, and whoever waits for it to be accepted. */
  ack(chatId: string, localId: string): void {
    this.host.events.emit({ type: 'chat.input_ack', chatId, localId });
    this.acceptWaiters.get(this.key(chatId, localId))?.();
  }

  private key(chatId: string, localId: string): string {
    return `${chatId}\u0000${localId}`;
  }
}
