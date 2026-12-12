import { statedEndOf, type StopActor } from '../turnControl.js';
import type { ChatPart } from './context.js';
import type { ForkRun } from './turnRequest.js';

export type SideTurnsHost = ChatPart<
  'branches' | 'metaStore' | 'parks' | 'stopChat' | 'sessionTurns' | 'turnControl'
>;

/**
 * A side branch never becomes the chat's active track (spec/04 § Branching): it takes turns beside the
 * chat's own turn, on a session of its own.
 */
export class SideTurns {
  constructor(private readonly host: SideTurnsHost) {}

  /** Send input to one branch: its session takes it, now or behind what the agent is doing. */
  async send(req: {
    chatId: string;
    branchId: string;
    message: string;
    localId: string;
    fork?: ForkRun;
  }): Promise<void> {
    const { host } = this;
    const { chatId, branchId, message, localId, fork } = req;
    host.chatState.require(chatId);
    if (!host.branches.graph(chatId).branches.some((b) => b.branchId === branchId)) {
      throw new Error(`sendToBranch: chat ${chatId} has no branch ${branchId}`);
    }
    const reminder = host.branches.consumeSendBacks(chatId, branchId);
    await host.sessionTurns.send(
      { chatId, branchId, message, localId, ...(fork ? { fork } : {}) },
      reminder + message,
    );
  }

  /** Stop one branch's running turn, or do nothing if it has none. */
  async stop(chatId: string, branchId: string, by: StopActor): Promise<void> {
    const { host } = this;
    host.parks.cancelBranchWait(chatId, branchId);
    // Stated before the turn can end, so the end it makes already carries it.
    const stopped = host.sessionTurns.stop(chatId, branchId);
    host.turnControl.end(chatId, statedEndOf(by), branchId);
    await stopped;
  }

  /** Stop the user's whole chat: every other branch first (the chat's own turn may take a while to wind down), then the chat's own turn. */
  async stopAll(chatId: string, by: StopActor): Promise<void> {
    await Promise.all(this.others(chatId).map((branchId) => this.stop(chatId, branchId, by)));
    await this.host.stopChat(chatId, by);
  }

  /** The chat is archived: no branch runs on, and what each had waiting is withdrawn. */
  async cancelAll(chatId: string): Promise<void> {
    await Promise.all(this.others(chatId).map((branchId) => this.stop(chatId, branchId, 'other')));
  }

  private others(chatId: string): string[] {
    const meta = this.host.metaStore.read(chatId);
    return (meta?.branches ?? [])
      .map((b) => b.branchId)
      .filter((branchId) => branchId !== meta?.activeBranchId);
  }
}
