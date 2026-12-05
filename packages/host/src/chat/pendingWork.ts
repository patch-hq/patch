import type { ChatActivity } from '@patch/wire';
import type { WakeRecord } from '../wake.js';

export interface PendingWorkSources {
  watchCount(chatId: string): number;
  peekWake(chatId: string): WakeRecord | null;
  hasRunningDelegates(chatId: string): boolean;
  owed: {
    isOwed(chatId: string): boolean;
    isInterrupted(chatId: string): boolean;
    retrying(chatId: string): boolean;
  };
  turnRunning(chatId: string): boolean;
  activity(chatId: string): ChatActivity;
  hasGoal(chatId: string): boolean;
  busy(chatId: string): boolean;
  goalWorkArmed(chatId: string): boolean;
}

/** Every question about what a chat is still waiting on is answered here. */
export class PendingWork {
  constructor(private readonly src: PendingWorkSources) {}

  describe(chatId: string): { watches: number; delegates: boolean; oneShotWake: boolean } {
    const wake = this.src.peekWake(chatId);
    return {
      watches: this.src.watchCount(chatId),
      delegates: this.src.hasRunningDelegates(chatId),
      oneShotWake: wake !== null && wake.every === undefined,
    };
  }

  /** A running watch, a running delegate or a one-shot wake. A looping wake never completes. */
  awaitingOutside(chatId: string): boolean {
    const { watches, delegates, oneShotWake } = this.describe(chatId);
    return watches > 0 || delegates || oneShotWake;
  }

  /** A turn is running, owed, cut off and waiting for Continue, or in a retry. */
  turnPending(chatId: string): boolean {
    return (
      this.src.activity(chatId) === 'running' ||
      this.src.turnRunning(chatId) ||
      this.src.owed.isOwed(chatId) ||
      this.src.owed.isInterrupted(chatId) ||
      this.src.owed.retrying(chatId)
    );
  }

  hasWorkToComplete(chatId: string): boolean {
    return this.turnPending(chatId) || this.src.hasGoal(chatId) || this.awaitingOutside(chatId);
  }

  /** A watch or any wake, looping included: something that will run another turn by itself. */
  hasScheduledWork(chatId: string): boolean {
    return this.src.watchCount(chatId) > 0 || this.src.peekWake(chatId) !== null;
  }

  /** A goal is open but nothing could bring the chat back on its own. */
  isStranded(chatId: string): boolean {
    return (
      this.src.hasGoal(chatId) &&
      this.src.activity(chatId) === 'idle' &&
      !this.src.busy(chatId) &&
      !this.turnPending(chatId) &&
      !this.src.goalWorkArmed(chatId) &&
      !this.hasScheduledWork(chatId) &&
      !this.src.hasRunningDelegates(chatId)
    );
  }
}
