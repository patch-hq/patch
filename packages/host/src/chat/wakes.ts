import { randomUUID } from 'node:crypto';
import type { ChatLastError } from '../chatState.js';
import { planWake, type WakeRecord, type WakeRequest } from '../wake.js';
import type { ChatPart } from './context.js';
import { ChatNotFoundError } from './errors.js';

/** A failure older than this is never resumed, so holding wakes for it would hold them for ever. */
const STALE_RETRY_CUTOFF_MS = 6 * 60 * 60 * 1000;

export type ChatWakesHost = ChatPart<'parks' | 'pump' | 'runs' | 'startup' | 'wake'>;

/** A chat's self-wake (spec/02 § Self-wake): armed by the agent, delivered back into the same chat. */
export class ChatWakes {
  constructor(private readonly host: ChatWakesHost) {}

  /**
   * Arm (or REPLACE) the chat's wake. Returns the fire time, and the wake it replaced; `unchanged` when
   * the request only re-arms the loop already running.
   */
  schedule(
    chatId: string,
    req: WakeRequest,
  ): { fireAt: number; unchanged?: true; replaced?: WakeRecord } {
    const { host } = this;
    if (!host.chatState.get(chatId) && !host.metaStore.read(chatId)) {
      throw new ChatNotFoundError(chatId);
    }
    const prior = host.wake.peek(chatId) ?? undefined;
    const plan = planWake(chatId, req, host.now(), prior);
    if ('unchanged' in plan) return { fireAt: plan.unchanged.fireAt, unchanged: true };
    const { rec } = plan;
    host.wake.schedule(rec);
    host.logger.info(
      { chatId, fireAt: rec.fireAt, notAfter: rec.notAfter, every: rec.every },
      'wake: scheduled',
    );
    // Surfaces show the pending wake as a bar above the chat, so an armed (or replaced) wake must
    // reach them immediately (spec/02 § Self-wake, "Visible, never invisible").
    host.emitState(chatId);
    return prior ? { fireAt: rec.fireAt, replaced: prior } : { fireAt: rec.fireAt };
  }

  /** Cancel a chat's pending self-wake (stop the loop). Returns whether one existed. */
  cancel(chatId: string): boolean {
    const had = this.host.wake.cancel(chatId);
    // Re-emit so the wake bar clears on every surface the moment the loop stops.
    this.host.emitState(chatId);
    return had;
  }

  /**
   * Is this chat stalled on credit, so a self-wake delivered now would only stack behind the turn that
   * failed? Blocked by a limit, parked with a turn owed, or ERRORED on a spent account (no park or
   * timer): without the third, a loop's wakes kept landing in such a chat, one per tick, and were all
   * replayed at once when credit returned.
   */
  isWaitingOnCredit(chatId: string): boolean {
    const { host } = this;
    if (host.parks.waitingOnCredit(chatId)) return true;
    if (host.runs.has(chatId)) return false;
    const last =
      (host.metaStore.read(chatId)?.lastError as ChatLastError | undefined) ??
      host.chatState.get(chatId)?.lastError;
    return last?.outOfCredit === true && host.now() - last.at <= STALE_RETRY_CUTOFF_MS;
  }

  /**
   * Deliver a fired wake into its chat as a new turn. Lazy-hydrates a chat that's on disk but not in
   * memory; drops silently if the chat was deleted. The `[wake]` prefix rides in the message (data, not
   * directive) so the agent knows the turn came from its own timer, not the user.
   */
  async deliver(chatId: string, message: string): Promise<void> {
    const { host } = this;
    if (!host.startup.ensureLoaded(chatId)) {
      host.logger.warn({ chatId }, 'wake: chat gone, dropping');
      return;
    }
    // The wake file is already cleared by the time we get here (one-shot): this emit takes the bar down.
    host.emitState(chatId);
    // spec/09 § Whose turn it was — the chat woke ITSELF: the turn runs normally, it just does not ring
    // the doorbell when it ends.
    await host.pump.sendInput({ chatId, message, localId: randomUUID(), origin: 'machine' });
  }
}
