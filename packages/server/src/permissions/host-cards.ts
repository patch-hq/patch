// The cards a host holds for requests of its own (an agent's tool, a folder to trust, the screen): the server
// answers nothing about them, but must know which request an answer is for to know who may give it.

import type { RequestId } from '@patch/wire/access';

export class HostCards {
  private readonly open = new Map<
    string,
    { hostId: string; chatId: string; request: RequestId | undefined; question: boolean }
  >();

  /** `question`: the card is the agent's own `AskUserQuestion`, which is answered by choosing, not allowed. */
  shown(
    hostId: string,
    requestId: string,
    chatId: string,
    request: RequestId | undefined,
    question = false,
  ): void {
    this.open.set(requestId, { hostId, chatId, request, question });
  }

  /** The chat a card was shown for, or nothing for one the host has not shown this server. */
  chatOf(requestId: string): string | undefined {
    return this.open.get(requestId)?.chatId;
  }

  /** Whether the card is an `AskUserQuestion`. */
  isQuestion(requestId: string): boolean {
    return this.open.get(requestId)?.question === true;
  }

  settled(requestId: string): void {
    this.open.delete(requestId);
  }

  /** A host that is gone says nothing of what it dropped; it shows the cards it still holds again when it is back. */
  forgetHost(hostId: string): void {
    for (const [id, card] of this.open) if (card.hostId === hostId) this.open.delete(id);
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
