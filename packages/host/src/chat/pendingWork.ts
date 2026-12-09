import type { ChatPart } from './context.js';

export type PendingWorkHost = ChatPart<
  'watch' | 'wake' | 'delegates' | 'recovery' | 'turnControl' | 'stateEvent' | 'goals' | 'pump'
>;

/** Every question about what a chat is still waiting on is answered here. */
export class PendingWork {
  constructor(private readonly host: PendingWorkHost) {}

  hasRunningDelegates(chatId: string): boolean {
    return this.host.delegates.running(chatId).length > 0;
  }

  /** Something an until-complete snooze can wait on with no goal: a turn running, or an agent. */
  hasRunningTurnOrDelegates(chatId: string): boolean {
    return (
      this.host.stateEvent.aggregateActivity(chatId) === 'running' ||
      this.hasRunningDelegates(chatId)
    );
  }

  private hasGoal(chatId: string): boolean {
    return (this.host.chatState.get(chatId)?.goal ?? null) !== null;
  }

  describe(chatId: string): { watches: number; delegates: boolean; oneShotWake: boolean } {
    const wake = this.host.wake.peek(chatId);
    return {
      watches: this.host.watch.count(chatId),
      delegates: this.hasRunningDelegates(chatId),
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
      this.host.stateEvent.aggregateActivity(chatId) === 'running' ||
      this.host.turnControl.isRunning(chatId) ||
      this.host.recovery.isOwed(chatId) ||
      this.host.recovery.isInterrupted(chatId) ||
      this.host.recovery.retrying(chatId)
    );
  }

  /** What an until-complete snooze waits for. A running watch is not on the list: only agents and a one-shot wake are. */
  hasWorkToComplete(chatId: string): boolean {
    const { delegates, oneShotWake } = this.describe(chatId);
    return this.turnPending(chatId) || this.hasGoal(chatId) || delegates || oneShotWake;
  }

  /** A watch or any wake, looping included: something that will run another turn by itself. */
  hasScheduledWork(chatId: string): boolean {
    return this.host.watch.count(chatId) > 0 || this.host.wake.peek(chatId) !== null;
  }

  /** A goal is open but nothing could bring the chat back on its own. */
  isStranded(chatId: string): boolean {
    return (
      this.hasGoal(chatId) &&
      this.host.stateEvent.aggregateActivity(chatId) === 'idle' &&
      !this.host.pump.pumping.has(chatId) &&
      !this.turnPending(chatId) &&
      !this.host.goals.workArmed(chatId) &&
      !this.hasScheduledWork(chatId) &&
      !this.hasRunningDelegates(chatId)
    );
  }
}
