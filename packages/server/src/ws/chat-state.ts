import type { WireEvent } from '@patch/wire';
import type { Logger } from 'pino';
import type { SurfaceConnections } from '../areas/connections.js';
import type { ChatState } from '../chat-state.js';
import type { HostLink } from '../host-link.js';

export interface ChatStateDeps {
  logger: Logger;
  chatState: Pick<ChatState, 'open'>;
  hostLink: Pick<HostLink, 'send'>;
  connections: Pick<SurfaceConnections, 'sendToAll'>;
}

/** What the server itself says about a chat's status, and the Continue a surface asks for. */
export class ChatStateRelay {
  constructor(private readonly deps: ChatStateDeps) {}

  /** Send a `chat.state` the server itself produced to every surface. */
  broadcast(event: Extract<WireEvent, { type: 'chat.state' }>): void {
    this.deps.connections.sendToAll(event);
  }

  /** Relay a Continue to the chat's host, only for a chat the server reads as Failed. The host decides from its own state. */
  async forwardContinue(chatId: string, surfaceId: string): Promise<boolean> {
    const state = (await this.deps.chatState.open(chatId))?.chatStatus?.state;
    if (state !== 'failed') {
      this.deps.logger.info({ chatId, state }, 'continue: the chat has not failed; dropped');
      return false;
    }
    this.deps.hostLink.send(surfaceId, { type: 'chat.continue_request', chatId });
    return true;
  }
}
