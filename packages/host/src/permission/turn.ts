import { randomUUID } from 'node:crypto';
import type { Daemon } from '../chatRunner.js';

/**
 * The turn a chat works for now, which ends an approval that lasts: the outermost chat above it with a turn
 * running, since that is the chat its card is on, or its own. With none running, what is asked is asked alone.
 */
export function turnFor(
  chatId: string,
  { chatState, turnControl }: Pick<Daemon, 'chatState' | 'turnControl'>,
): string {
  const chain = [chatId];
  let above: string | undefined;
  while ((above = chatState.get(chain[0]!)?.subagent?.parentChatId)) chain.unshift(above);
  for (const chat of chain) {
    const turnId = turnControl.turnIdOf(chat);
    if (turnId !== undefined) return turnId;
  }
  return randomUUID();
}
