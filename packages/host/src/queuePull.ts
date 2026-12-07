// Asking the server what is waiting for a chat (spec/04 § Message queueing).
//
// A message sent behind a running turn waits on the server. At a tool boundary the host asks for it here, so it
// reaches the agent before the turn ends. The answer comes back on the same
// link; if it does not come in time, or the link is down, the turn goes on
// without it and the server hands the message over when the chat goes idle.

import { randomUUID } from 'node:crypto';
import type { ChatInputEvent, PatchQueuePullResponseEvent } from '@patch/wire';
import type { Logger } from 'pino';
import { chatInputToSendOptions, type SendInputOptions } from './sendOptions.js';
import type { LinkPort } from './linkPort.js';

export const QUEUE_PULL_TIMEOUT_MS = 2_000;

export interface QueuePullClientOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  timeoutMs?: number;
}

/** Where a late answer goes: the host's own input pump. */
export interface LatePump {
  sendInput(options: SendInputOptions): Promise<unknown>;
}

export class QueuePullClient {
  private readonly pending = new Map<string, (items: ChatInputEvent[]) => void>();
  /** Requests given up on, by id, so a late answer can still be handed on. */
  private readonly abandoned = new Map<string, string>();

  private late: { pump: LatePump; logger: Logger } | undefined;

  constructor(private readonly opts: QueuePullClientOptions) {}

  /**
   * Once, when the pump exists. A server answer that comes after the pull timed
   * out has already left the server's queue, so those messages join the host's
   * own like any other: nothing else would ever send them.
   */
  attach(pump: LatePump, logger: Logger): void {
    if (this.late) throw new Error('queue pull: pump attached twice');
    this.late = { pump, logger };
  }

  /** What is waiting for this chat on the server, oldest first. Empty when it cannot be asked. */
  async pull(chatId: string): Promise<ChatInputEvent[]> {
    if (!this.opts.isLinkOnline()) return [];
    const requestId = randomUUID();
    return await new Promise<ChatInputEvent[]>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.abandoned.set(requestId, chatId);
        resolve([]);
      }, this.opts.timeoutMs ?? QUEUE_PULL_TIMEOUT_MS);
      timer.unref();
      this.pending.set(requestId, (items) => {
        clearTimeout(timer);
        resolve(items);
      });
      this.opts.emit({ type: 'patch.queue_pull.request', requestId, chatId });
    });
  }

  handleResponse(event: PatchQueuePullResponseEvent): void {
    const lateChat = this.abandoned.get(event.requestId);
    if (lateChat !== undefined) {
      this.abandoned.delete(event.requestId);
      if (event.items.length > 0) this.deliverLate(lateChat, event.items);
      return;
    }
    const resolve = this.pending.get(event.requestId);
    if (!resolve) return;
    this.pending.delete(event.requestId);
    resolve(event.items);
  }

  private deliverLate(chatId: string, items: ChatInputEvent[]): void {
    if (!this.late) throw new Error('queue pull: late answer before the pump was attached');
    const { pump, logger } = this.late;
    for (const item of items) {
      pump.sendInput(chatInputToSendOptions(item)).catch((err: unknown) => {
        logger.error({ chatId, localId: item.localId, err }, 'late queue pull: could not deliver');
      });
    }
  }
}
