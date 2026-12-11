import type { ChatStateEvent } from '@patch/wire';
import type { ChatRegistry } from '../../src/chat-registry.js';

type Fields = Partial<
  Pick<
    ChatStateEvent,
    | 'status'
    | 'hidden'
    | 'snoozedUntil'
    | 'pinned'
    | 'pinnedAt'
    | 'lastUpdated'
    | 'lastUserActivity'
    | 'createdAt'
    | 'name'
    | 'statusSummary'
    | 'preview'
  >
> & { folder?: string; hostId?: string };

/** A chat the registry holds, as a host announced it (`chat.spawned`, then `chat.state`). */
export function seedChat(reg: ChatRegistry, chatId: string, f: Fields = {}): void {
  const { folder = '/proj/a', hostId = 'h1', ...state } = f;
  reg.observe({ type: 'chat.spawned', hostId, chatId, folder });
  reg.observe({
    type: 'chat.state',
    permissionMode: 'auto',
    chatId,
    hostId,
    folder,
    lastUpdated: 1,
    status: 'active',
    ...state,
  });
}
