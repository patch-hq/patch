// A chat its host no longer has (spec/12 § Guaranteed input delivery). The host cannot write in it, so the server
// writes there what was sent to it and not delivered, in full: this is the only writer such a chat has.

import type { ChatErrorEvent } from '@patch/wire';
import type { RecordStore } from './record-store.js';

export interface LostMessage {
  chatId: string;
  localId: string;
  text: string;
}

export const lostChatText = (hostName: string): string =>
  `Not sent: ${hostName} no longer has this chat, so its agent can't be carried on.`;

export class LostChats {
  /** Per chat, the last seq given out here: an entry may still be on its way to the record when the next is asked for. */
  private readonly given = new Map<string, number>();

  constructor(
    private readonly deps: {
      records: Pick<RecordStore, 'nextSeq'>;
      /** The name of the host the chat was on. */
      hostName: (chatId: string) => string;
    },
  ) {}

  /** The entry that says, in the chat, that `message` was not delivered. */
  async entry({ chatId, localId, text }: LostMessage): Promise<ChatErrorEvent> {
    const next = await this.deps.records.nextSeq(chatId);
    const seq = Math.max(next, (this.given.get(chatId) ?? -1) + 1);
    this.given.set(chatId, seq);
    return {
      type: 'chat.error',
      chatId,
      error: {
        code: 'chat_not_found',
        message: `${lostChatText(this.deps.hostName(chatId))} “${text}”`,
      },
      seq,
      rejectedLocalId: localId,
    };
  }
}
