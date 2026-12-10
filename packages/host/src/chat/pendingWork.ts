import type { ChatPart } from './context.js';

export type PendingWorkHost = ChatPart<
  'watch' | 'wake' | 'delegates' | 'recovery' | 'turnControl' | 'stateEvent'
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

  private goalOpen(chatId: string): boolean {
    return (this.host.chatState.get(chatId)?.goal ?? null) !== null;
  }

  describe(chatId: string): { watches: number; delegates: boolean; oneShotWake: boolean } {
    const wake = this.host.wake.peek(chatId);
    return {
      watches: this.host.watch.count(chatId),
      delegates: this.host.delegates.running(chatId).length > 0,
      oneShotWake: wake !== null && wake.every === undefined,
    };
  }

  /**
   * What an until-done snooze waits for: a turn running, about to start, owed, cut off or retrying;
   * work the server queue holds; an open goal; a running agent; a one-shot wake. Looping wakes and
   * background tasks do not hold it, and a watch holds it only through the goal, which defers its
   * judgement while the watch runs.
   */
  holds(chatId: string): boolean {
    const { host } = this;
    const { delegates, oneShotWake } = this.describe(chatId);
    return (
      host.stateEvent.aggregateActivity(chatId) === 'running' ||
      host.turnControl.isRunning(chatId) ||
      host.recovery.isOwed(chatId) ||
      host.recovery.isInterrupted(chatId) ||
      host.recovery.retrying(chatId) ||
      this.queueHeld.has(chatId) ||
      this.goalOpen(chatId) ||
      delegates ||
      oneShotWake
    );
  }

  /** A running watch, a running delegate or a one-shot wake: what the goal runner waits on instead of judging. */
  awaitingOutside(chatId: string): boolean {
    const { watches, delegates, oneShotWake } = this.describe(chatId);
    return watches > 0 || delegates || oneShotWake;
  }

  /** A watch or any wake, looping included: something that will run another turn by itself. */
  hasScheduledWork(chatId: string): boolean {
    return this.host.watch.count(chatId) > 0 || this.host.wake.peek(chatId) !== null;
  }
}
