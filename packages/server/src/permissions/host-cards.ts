// The cards a host holds for requests of its own (an agent's tool, a folder to trust, the screen): the server
// answers nothing about them, but must know which request an answer is for to know who may give it.

import type { RequestId } from '@patch/wire/access';

export class HostCards {
  private readonly open = new Map<string, { chatId: string; request: RequestId | undefined }>();

  shown(requestId: string, chatId: string, request: RequestId | undefined): void {
    this.open.set(requestId, { chatId, request });
  }

  settled(requestId: string): void {
    this.open.delete(requestId);
  }

  forgetChat(chatId: string): void {
    for (const [id, card] of this.open) if (card.chatId === chatId) this.open.delete(id);
  }

  /** A card the host showed this server, whatever it is for: a question or a plain tool has no request to name. */
  knows(requestId: string): boolean {
    return this.open.has(requestId);
  }

  /** What the card is for, or nothing for one the host has not shown this server. */
  requestOf(requestId: string): RequestId | undefined {
    return this.open.get(requestId)?.request;
  }
}
