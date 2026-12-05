import type { WakeRecord } from '../wake.js';

export interface PendingWorkSources {
  watchCount(chatId: string): number;
  peekWake(chatId: string): WakeRecord | null;
  hasRunningDelegates(chatId: string): boolean;
}

/**
 * What a chat is waiting on that will bring it back without a person: a running
 * watch, a running delegate or a one-shot wake. A looping wake never completes,
 * so it is not something to wait for.
 */
export class PendingWork {
  constructor(private readonly src: PendingWorkSources) {}

  watches(chatId: string): number {
    return this.src.watchCount(chatId);
  }

  delegates(chatId: string): boolean {
    return this.src.hasRunningDelegates(chatId);
  }

  oneShotWake(chatId: string): boolean {
    const wake = this.src.peekWake(chatId);
    return wake !== null && wake.every === undefined;
  }

  awaitingOutside(chatId: string): boolean {
    return this.watches(chatId) > 0 || this.delegates(chatId) || this.oneShotWake(chatId);
  }
}
