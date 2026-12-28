// The latest messages one chat sent another. A message is written into the target's record as its
// turn starts, so behind a running turn that is well after the send was answered; until then this is
// what says who sent it. Past `KEPT`, and after a restart, only the record does.

const KEPT = 1_000;

export interface SentMessage {
  sourceChatId: string;
  targetChatId: string;
  localId: string;
}

const keyOf = (m: SentMessage) => JSON.stringify([m.sourceChatId, m.targetChatId, m.localId]);

export class SentMessages {
  private readonly keys = new Set<string>();

  add(message: SentMessage): void {
    this.keys.add(keyOf(message));
    if (this.keys.size > KEPT) this.keys.delete(this.keys.values().next().value!);
  }

  has(message: SentMessage): boolean {
    return this.keys.has(keyOf(message));
  }
}
