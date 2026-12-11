import type { ChatPart } from './context.js';
import { goalOpen } from './goalSet.js';

export type PendingWorkHost = ChatPart<
  'watch' | 'wake' | 'delegates' | 'recovery' | 'turnControl' | 'stateEvent' | 'permissions'
>;

/** Every question about what a chat is still waiting on is answered here, from the facts their owners keep. */
export class PendingWork {
  /** Chats the server's queue holds work for, or that sent a message back and have not heard yet. */
  private readonly queueHeld = new Set<string>();

  constructor(private readonly host: PendingWorkHost) {}

  /** A message sent back to the server's queue is held there until the server says otherwise, so the chat never reads as having nothing left in the gap. */
  holdQueue(chatId: string): void {
    this.queueHeld.add(chatId);
  }

  /** Take the server's word on what its queue holds (`chat.queue_held`); `complete` lists every chat it holds work for. A chat no longer held is looked at again, as whatever waited on it may now be done. */
  setQueueHeld(chats: ReadonlyArray<{ chatId: string; held: boolean }>, complete: boolean): void {
    const released = complete ? [...this.queueHeld] : [];
    if (complete) this.queueHeld.clear();
    for (const { chatId, held } of chats) {
      if (held) this.queueHeld.add(chatId);
      else if (this.queueHeld.delete(chatId)) released.push(chatId);
    }
    for (const chatId of released) {
      if (!this.queueHeld.has(chatId) && this.host.chatState.has(chatId))
        this.host.emitState(chatId);
    }
  }

  /** A delegate, or a watch or wake the agent said belongs to the goal, is still out: the goal waits for it instead of being judged. */
  awaitingOutside(chatId: string): boolean {
    const { host } = this;
    const wake = host.wake.peek(chatId);
    return (
      host.delegates.running(chatId).length > 0 ||
      host.watch.countOwned(chatId) > 0 ||
      (wake !== null && wake.ownedByGoal !== false)
    );
  }

  /**
   * The chat is at rest: no turn running, about to start, owed, cut off or retrying, no permission
   * waiting, nothing the server's queue holds for it, and nothing the goal waits on. What the goal
   * judge waits for.
   */
  stopped(chatId: string): boolean {
    const { host } = this;
    return !(
      host.stateEvent.aggregateActivity(chatId) === 'running' ||
      host.turnControl.isRunning(chatId) ||
      host.recovery.isOwed(chatId) ||
      host.recovery.isInterrupted(chatId) ||
      host.recovery.retrying(chatId) ||
      host.permissions.hasPending(chatId) ||
      this.queueHeld.has(chatId) ||
      this.awaitingOutside(chatId)
    );
  }

  /**
   * What an until-done snooze waits for: anything that stops the chat being at rest, an open goal, or
   * a one-shot wake. Unowned watches and looping wakes do not hold it.
   */
  holds(chatId: string): boolean {
    const wake = this.host.wake.peek(chatId);
    return (
      !this.stopped(chatId) ||
      goalOpen(this.host.chatState.get(chatId)?.goalSet) ||
      (wake !== null && wake.every === undefined)
    );
  }

  /** A watch or any wake, looping included: something that will run another turn by itself. */
  hasScheduledWork(chatId: string): boolean {
    return this.host.watch.count(chatId) > 0 || this.host.wake.peek(chatId) !== null;
  }
}
