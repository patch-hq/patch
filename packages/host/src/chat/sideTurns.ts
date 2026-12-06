import type { StopActor, TurnControl } from '../turnControl.js';
import { statedEndOf } from '../turnControl.js';
import type { BrowserService } from '../browserService.js';
import { ChatNotFoundError } from './errors.js';
import type { BranchGraph } from './branchGraph.js';
import type { ChatHostCore } from './hostCore.js';
import type { ForkRun, TurnRequest } from './turnRequest.js';
import { SIDE_TRACK_POLICY, type TurnRun } from './turnRun.js';

export interface SideTurnsHost extends ChatHostCore {
  readonly turnControl: TurnControl<TurnRun>;
  readonly branches: Pick<BranchGraph, 'graph' | 'consumeSendBacks' | 'generateName'>;
  readonly browser: Pick<BrowserService, 'closeForChat'>;
  runTurn(req: TurnRequest): Promise<boolean>;
  stopChat(chatId: string, by: StopActor): Promise<void>;
}

/**
 * A side branch never becomes the chat's active track (spec/04 § Branching): it takes turns on its
 * own line, one at a time, beside the chat's own turn. Each is an ordinary turn on the branch's
 * track whose policy leaves the chat alone.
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
    if (!host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    if (!host.branches.graph(chatId).branches.some((b) => b.branchId === branchId)) {
      throw new Error(`sendToBranch: chat ${chatId} has no branch ${branchId}`);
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
      let turn: { message: string; localId: string; fork?: ForkRun } | undefined = {
        message,
        localId,
        ...(fork ? { fork } : {}),
      };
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

  private async run(
    chatId: string,
    branchId: string,
    turn: { message: string; localId: string; fork?: ForkRun },
  ): Promise<void> {
    const { host } = this;
    const reminder = host.branches.consumeSendBacks(chatId, branchId);
    await host.runTurn({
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
  stop(chatId: string, branchId: string, by: StopActor): void {
    this.host.turnControl.end(chatId, statedEndOf(by), branchId);
  }

  /** Stop the user's whole chat: every other branch first (the chat's own turn may take a while to wind down), then the chat's own turn. */
  async stopAll(chatId: string, by: StopActor): Promise<void> {
    for (const branchId of this.others(chatId)) this.stop(chatId, branchId, by);
    await this.host.stopChat(chatId, by);
  }

  /** The chat is archived: nothing waits on a branch's line and no branch runs on. */
  cancelAll(chatId: string): void {
    for (const branchId of this.others(chatId)) {
      for (const queued of this.host.turnControl.drainQueued(chatId, branchId)) {
        this.host.events.emit({
          type: 'chat.dequeued',
          chatId,
          localId: queued.localId,
          reason: 'cancelled',
        });
      }
      this.stop(chatId, branchId, 'other');
    }
  }

  private others(chatId: string): string[] {
    const meta = this.host.metaStore.read(chatId);
    return (meta?.branches ?? [])
      .map((b) => b.branchId)
      .filter((branchId) => branchId !== meta?.activeBranchId);
  }
}
