import type { ChatPart } from './context.js';

/**
 * The chat has no more use for this computer: its agent browser closes and its screen session ends.
 * Called where the chat comes to rest (once no side branch is running) and where it is archived or deleted.
 */
export function releaseComputer(host: ChatPart<'browser' | 'screen'>, chatId: string): void {
  host.browser.closeForChat(chatId);
  host.screen.session.chatRested(chatId);
}
