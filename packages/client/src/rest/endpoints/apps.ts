import type { ConnectedApp, ConnectedAppCreate } from '@patch/wire';
import { request } from '../request.js';

/** Connected apps (spec/01 § App items). `key` is answered once, when the app is made. */
export const appsApi = {
  listApps: () => request<{ apps: ConnectedApp[] }>('/api/apps'),
  connectApp: (body: ConnectedAppCreate) =>
    request<{ app: ConnectedApp; key: string }>('/api/apps', { method: 'POST', body }),
  removeApp: (id: string) =>
    request<{ ok: true }>(`/api/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
