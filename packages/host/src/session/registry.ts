// chatId → its session. The one place sessions are found, created and closed
// for reasons that come from outside the session.

import { ChatSession, type CloseReason, type StartedProcess } from './ChatSession.js';

export class SessionRegistry {
  private readonly sessions = new Map<string, ChatSession>();
  /** Chats whose session is idle, oldest first: the quietest is closed first under memory pressure. */
  private readonly idleOrder = new Set<string>();

  constructor(private readonly create: (chatId: string) => ChatSession) {}

  get(chatId: string): ChatSession | undefined {
    return this.sessions.get(chatId);
  }

  /** The chat's session, made on first use. */
  open(chatId: string): ChatSession {
    let session = this.sessions.get(chatId);
    if (session === undefined) {
      session = this.create(chatId);
      session.onStateChange((state) => {
        if (state === 'idle') this.idleOrder.add(chatId);
        else this.idleOrder.delete(chatId);
      });
      this.sessions.set(chatId, session);
    }
    return session;
  }

  /** Pick up a chat after a host restart: take over its surviving process, or recover without one. */
  async resume(chatId: string, survivor: StartedProcess | undefined): Promise<void> {
    await this.open(chatId).resume(survivor);
  }

  async close(chatId: string, reason: CloseReason): Promise<void> {
    await this.sessions.get(chatId)?.close(reason);
  }

  /** Close the session that has been idle longest. Returns its chat, or undefined when none is idle. */
  async releaseMemory(): Promise<string | undefined> {
    const [quietest] = this.idleOrder;
    if (quietest === undefined) return undefined;
    await this.close(quietest, 'memory');
    return quietest;
  }

  async closeAll(reason: CloseReason): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id, reason)));
  }

  /** Forget a chat that is gone; its session must already be closed. */
  forget(chatId: string): void {
    this.sessions.delete(chatId);
    this.idleOrder.delete(chatId);
  }
}
