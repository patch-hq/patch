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
  /** Settings → Agent behavior: continue an interrupted turn by itself once its host is back. */
  autoContinueInterrupted?: () => boolean;
}

/** What the server itself says about a chat's status, and the Continue it may send on a chat's behalf. */
export class ChatStateRelay {
  /** The label the server's own sends to a host carry, in place of a surface's. */
  private readonly serverSurfaceId = `server-${randomUUID()}`;

  constructor(private readonly deps: ChatStateDeps) {}

  /** Send a `chat.state` the server itself produced to every surface. */
  broadcast(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    this.noteStatus(event.chatId, event.chatStatus?.state);
    this.deps.connections.sendToAll(event);
  }

  /** With automatic continue on, the host is asked to continue the moment a chat reads Interrupted (spec/12 § Continue). */
  noteStatus(chatId: string, state: string | undefined): void {
    if (state === 'interrupted' && this.deps.autoContinueInterrupted?.() === true) {
      this.forwardContinue(chatId, this.serverSurfaceId);
    }
  }

  /**
   * Relay a Continue to the chat's host, only for a chat the server reads as
   * Interrupted (or Failed, for the error row's Continue). The host decides
   * from its own state; the server keeps no record of having asked.
   */
  forwardContinue(chatId: string, surfaceId: string): boolean {
    const row = this.deps.chatRegistry.get(chatId);
    const state = row?.chatStatus?.state;
    if (state !== 'interrupted' && state !== 'failed') {
      this.deps.logger.info({ chatId, state }, 'continue: the chat is not interrupted; dropped');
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
