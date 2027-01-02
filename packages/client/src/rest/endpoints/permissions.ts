import type { ChatLevels, Group } from '@patch/wire/access';
import { request } from '../request.js';

/** What each chat holds at its own level (spec/10 § Agent access). */
export const permissionsApi = {
  chatLevels: (chatId: string) =>
    request<ChatLevels>(`/api/permissions/chats/${encodeURIComponent(chatId)}`),
  // The host's own groups are undone by the request that gave the level; the server sends it on to that host.
  undoChatLevel: (chatId: string, group: Group, requestId?: string) =>
    request<void>(
      `/api/permissions/chats/${encodeURIComponent(chatId)}/${encodeURIComponent(group)}${requestId === undefined ? '' : `?requestId=${encodeURIComponent(requestId)}`}`,
      { method: 'DELETE' },
    ),
};
