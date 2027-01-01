import { randomUUID } from 'node:crypto';
import type { Daemon } from '../chatRunner.js';

/** The chats a chat works for, outermost first, and itself: a subagent does the work of the chat above it. */
export function worksFor(chatId: string, { chatState }: Pick<Daemon, 'chatState'>): string[] {
  const chain = [chatId];
  let above: string | undefined;
  while ((above = chatState.get(chain[0]!)?.subagent?.parentChatId)) chain.unshift(above);
  return chain;
}

/** Whether someone is there to answer what a chat's agent asks: in its own turn, or that of a chat it works for. */
export const isAttended = (
  chatId: string,
  daemon: Pick<Daemon, 'chatState' | 'turnOrigins'>,
): boolean => worksFor(chatId, daemon).some((id) => daemon.turnOrigins.isAttended(id));

/**
 * The turn a chat works for now, which ends an approval that lasts: the outermost chat above it with a turn
 * running, since that is the chat its card is on, or its own. With none running, what is asked is asked alone.
 */
export function turnFor(chatId: string, daemon: Pick<Daemon, 'chatState' | 'turnControl'>): string {
  for (const chat of worksFor(chatId, daemon)) {
    const turnId = daemon.turnControl.turnIdOf(chat);
    if (turnId !== undefined) return turnId;
  }
  return randomUUID();
}
