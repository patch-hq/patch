import type { Area, PermissionAllowances } from '@patch/wire';
import { request } from '../request.js';

/** Sensitive actions (spec/10 § Callers): what each chat is always allowed. */
export const permissionsApi = {
  permissionAllowances: () => request<PermissionAllowances>('/api/permissions/allowances'),
  removePermissionAllowance: (chatId: string, area: Area) =>
    request<void>(
      `/api/permissions/allowances/${encodeURIComponent(chatId)}/${encodeURIComponent(area)}`,
      { method: 'DELETE' },
    ),
};
