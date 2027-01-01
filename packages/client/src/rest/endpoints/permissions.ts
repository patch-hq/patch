import type { Area, PermissionAllowances } from '@patch/wire';
import type { ChatLevels, SettingGroup } from '@patch/wire/access';
import { request } from '../request.js';

/** Sensitive actions (spec/10 § Callers): what each chat is always allowed. */
export const permissionsApi = {
  permissionAllowances: () => request<PermissionAllowances>('/api/permissions/allowances'),
  chatLevels: (chatId: string) =>
    request<ChatLevels>(`/api/permissions/chats/${encodeURIComponent(chatId)}`),
  undoChatLevel: (chatId: string, group: SettingGroup) =>
    request<void>(
      `/api/permissions/chats/${encodeURIComponent(chatId)}/${encodeURIComponent(group)}`,
      { method: 'DELETE' },
    ),
  removePermissionAllowance: (chatId: string, area: Area) =>
    request<void>(
      `/api/permissions/allowances/${encodeURIComponent(chatId)}/${encodeURIComponent(area)}`,
      { method: 'DELETE' },
    ),
};
