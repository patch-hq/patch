import { statedEndOf, type QueuedTurn, type StopActor } from '../turnControl.js';
import type { ChatPart } from './context.js';
import type { ForkRun } from './turnRequest.js';
import { SIDE_TRACK_POLICY } from './turnRun.js';

export type SideTurnsHost = ChatPart<
  'turnControl' | 'branches' | 'browser' | 'runQuery' | 'stopChat' | 'sessionTurns'
>;

/**
 * A side branch never becomes the chat's active track (spec/04 § Branching): it takes turns beside the
 * chat's own turn. A chat on sessions gives the branch a session of its own; any other chat runs them on
 * the branch's line, one at a time, each an ordinary turn on the branch's track whose policy leaves the
 * chat alone.
 */
export class SideTurns {
  constructor(private readonly host: SideTurnsHost) {}

  /** Send input to one branch: run it now, or queue it behind the branch's running turn. */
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
    if (host.sessionTurns.handles(chatId)) {
      const reminder = host.branches.consumeSendBacks(chatId, branchId);
      await host.sessionTurns.send(
        { chatId, branchId, message, localId, ...(fork ? { fork } : {}) },
        reminder + message,
      );
      return;
    }
    host.events.emit({ type: 'chat.input_ack', chatId, localId });
    if (host.turnControl.isRunning(chatId, branchId)) {
      const queueSeq = host.turnControl.enqueue(chatId, branchId, { message, localId });
      host.events.emit({
        type: 'chat.queued',
        chatId,
        localId,
        message,
        queueSeq,
        ownTurn: true,
      });
      return;
    }
    host.turnControl.openLane(chatId, branchId);
    try {
      let turn: QueuedTurn | undefined = { message, localId, ...(fork ? { fork } : {}) };
      while (turn) {
        await this.run(chatId, branchId, turn);
        turn = host.turnControl.nextQueued(chatId, branchId);
        if (turn) {
          host.events.emit({
            type: 'chat.dequeued',
            chatId,
            localId: turn.localId,
            reason: 'running',
          });
        }
      }
    } finally {
      host.turnControl.closeLane(chatId, branchId);
      if (!host.turnControl.isRunning(chatId)) host.browser.closeForChat(chatId);
    }
  }

  private async run(chatId: string, branchId: string, turn: QueuedTurn): Promise<void> {
    const { host } = this;
    const reminder = host.branches.consumeSendBacks(chatId, branchId);
    await host.runQuery({
      chatId,
      message: reminder + turn.message,
      localId: turn.localId,
      ...(turn.fork ? { fork: turn.fork } : {}),
      track: { branchId },
      policy: SIDE_TRACK_POLICY,
    });
    const branch = host.branches.graph(chatId).branches.find((b) => b.branchId === branchId);
    if (branch && !branch.name) host.branches.generateName(chatId, branchId, turn.message);
  }

  /** Stop one branch's running turn, or do nothing if it has none. */
  async stop(chatId: string, branchId: string, by: StopActor): Promise<void> {
    const { host } = this;
    // Stated before the turn can end, so the end it makes already carries it.
    const stopped = host.sessionTurns.handles(chatId)
      ? host.sessionTurns.stop(chatId, branchId)
      : undefined;
    host.turnControl.end(chatId, statedEndOf(by), branchId);
    await stopped;
  }

  /** Stop the user's whole chat: every other branch first (the chat's own turn may take a while to wind down), then the chat's own turn. */
  async stopAll(chatId: string, by: StopActor): Promise<void> {
    await Promise.all(this.others(chatId).map((branchId) => this.stop(chatId, branchId, by)));
    await this.host.stopChat(chatId, by);
  }

  /** The chat is archived: nothing waits on a branch's line and no branch runs on. */
  async cancelAll(chatId: string): Promise<void> {
    const { host } = this;
    await Promise.all(
      this.others(chatId).map((branchId) => {
        for (const queued of host.turnControl.drainQueued(chatId, branchId)) {
          host.events.emit({
            type: 'chat.dequeued',
            chatId,
            localId: queued.localId,
            reason: 'cancelled',
          });
        }
        return this.stop(chatId, branchId, 'other');
      }),
    );
  }

  private others(chatId: string): string[] {
    const meta = this.host.metaStore.read(chatId);
    return (meta?.branches ?? [])
      .map((b) => b.branchId)
      .filter((branchId) => branchId !== meta?.activeBranchId);
  }
}
