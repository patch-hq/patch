import { randomUUID } from 'node:crypto';
import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { SurfaceConnections } from '../areas/connections.js';
import type { ChatRegistry } from '../chat-registry.js';
import type { HostLink } from '../host-link.js';

export interface ChatStateDeps {
  logger: Logger;
  chatRegistry: Pick<ChatRegistry, 'get'>;
  hostLink: Pick<HostLink, 'send' | 'sendTo'>;
  connections: Pick<SurfaceConnections, 'sendToAll'>;
}

/** What the server itself says about a chat's status, and the Continue it may send on a chat's behalf. */
export class ChatStateRelay {
  /** The label the server's own sends to a host carry, in place of a surface's. */
  private readonly serverSurfaceId = `server-${randomUUID()}`;

  constructor(private readonly deps: ChatStateDeps) {}

  /** Send a `chat.state` the server itself produced to every surface. */
  broadcast(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    this.deps.connections.sendToAll(event);
  }

  /**
   * Relay a Continue to the chat's host, only for a chat the server reads as
   * Failed (the failure row's Continue). The host decides
   * from its own state; the server keeps no record of having asked.
   */
  forwardContinue(chatId: string, surfaceId: string): boolean {
    const row = this.deps.chatRegistry.get(chatId);
    const state = row?.chatStatus?.state;
    if (state !== 'failed') {
      this.deps.logger.info({ chatId, state }, 'continue: the chat has not failed; dropped');
      return false;
    }
    const event = { type: 'chat.continue_request', chatId } as const;
    if (surfaceId === this.serverSurfaceId && row?.hostId !== undefined) {
      this.deps.hostLink.sendTo(row.hostId, surfaceId, event);
    } else {
      this.deps.hostLink.send(surfaceId, event);
    }
    return true;
  }
}
