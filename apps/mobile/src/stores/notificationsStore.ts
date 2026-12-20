// Agent-notification log (spec/09 § bell), mirrored from the server.
//
// NO FALLBACK: a failed load leaves `error` set for the drawer to show, rather
// than presenting an empty list as the truth.

import type { NotificationEntry } from '@patch/client';
import { create } from 'zustand';
import { api } from '../api/rest';
import { whenReached } from '@patch/wire';

interface NotificationsState {
  items: NotificationEntry[];
  unread: number;
  error: string | null;
  load(): Promise<void>;
  markRead(target: { ids: string[] } | { all: true }): Promise<void>;
  _reset(): void;
}

export const useNotificationsStore = create<NotificationsState>((set) => ({
  items: [],
  unread: 0,
  error: null,
  async load() {
    try {
      const r = await whenReached(() => api.getNotifications());
      set({ items: r.items, unread: r.unread, error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
  async markRead(target) {
    try {
      const r = await api.markNotificationsRead(target);
      set({ items: r.items, unread: r.unread, error: null });
    } catch (e) {
      set({ error: (e as Error).message });
    }
  },
  _reset: () => set({ items: [], unread: 0, error: null }),
}));
