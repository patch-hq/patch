import type { ChatLevels, SettingGroup } from '@patch/wire/access';
import { request } from '../request.js';

/** What each chat holds at its own level (spec/10 § Agent access). */
export const permissionsApi = {
  chatLevels: (chatId: string) =>
    request<ChatLevels>(`/api/permissions/chats/${encodeURIComponent(chatId)}`),
  undoChatLevel: (chatId: string, group: SettingGroup) =>
    request<void>(
      `/api/permissions/chats/${encodeURIComponent(chatId)}/${encodeURIComponent(group)}`,
      { method: 'DELETE' },
    ),
};
