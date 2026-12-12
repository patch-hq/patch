// (chat, branch) → its session. The one place sessions are found, created and closed
// for reasons that come from outside the session.

import { turnKey } from '../turnControl.js';
import { ChatSession, type CloseReason, type StartedProcess } from './ChatSession.js';

export class SessionRegistry {
  private readonly sessions = new Map<
    string,
    { chatId: string; branchId: string; session: ChatSession }
  >();
  /** Sessions that are idle, oldest first: the quietest is closed first under memory pressure. */
  private readonly idleOrder = new Set<string>();

  constructor(private readonly create: (chatId: string, branchId: string) => ChatSession) {}

  get(chatId: string, branchId: string): ChatSession | undefined {
    return this.sessions.get(turnKey(chatId, branchId))?.session;
  }

  /** Every session the chat has, with the branch each serves. */
  of(chatId: string): Array<{ branchId: string; session: ChatSession }> {
    return [...this.sessions.values()].filter((s) => s.chatId === chatId);
  }

  /** The branch's session, made on first use. */
  open(chatId: string, branchId: string): ChatSession {
    const key = turnKey(chatId, branchId);
    let held = this.sessions.get(key);
    if (held === undefined) {
      const session = this.create(chatId, branchId);
      session.onStateChange((state) => {
        if (state === 'idle') this.idleOrder.add(key);
        else this.idleOrder.delete(key);
      });
      held = { chatId, branchId, session };
      this.sessions.set(key, held);
    }
    return held.session;
  }

  /** Pick up a branch after a host restart: take over its surviving process, or recover without one. */
  async resume(
    chatId: string,
    branchId: string,
    survivor: StartedProcess | undefined,
  ): Promise<void> {
    await this.open(chatId, branchId).resume(survivor);
  }

  async close(chatId: string, branchId: string, reason: CloseReason): Promise<void> {
    await this.get(chatId, branchId)?.close(reason);
  }

  /** Close every session the chat has. */
  async closeChat(chatId: string, reason: CloseReason): Promise<void> {
    await Promise.all(this.of(chatId).map((s) => s.session.close(reason)));
  }

  /** Close the session that has been idle longest. Returns its chat, or undefined when none is idle. */
  async releaseMemory(): Promise<string | undefined> {
    const [quietest] = this.idleOrder;
    const held = quietest === undefined ? undefined : this.sessions.get(quietest);
    if (held === undefined) return undefined;
    await held.session.close('memory');
    return held.chatId;
  }

  async closeAll(reason: CloseReason): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => s.session.close(reason)));
  }

  /** Forget a chat that is gone; its sessions must already be closed. */
  forget(chatId: string): void {
    for (const [key, held] of this.sessions) {
      if (held.chatId !== chatId) continue;
      this.sessions.delete(key);
      this.idleOrder.delete(key);
    }
  }
}
