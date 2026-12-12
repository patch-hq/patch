// What the Jobs tab is showing: its Jobs or Webhooks page, and the group the Webhooks list is
// narrowed to. Held for the session like the Jobs filter, so leaving the page and coming back
// does not put it back the way it was.

import { create } from 'zustand';

export type JobsPageKind = 'jobs' | 'webhooks';

interface WebhooksView {
  page: JobsPageKind;
  /** The group the list is narrowed to, or null for All. */
  group: string | null;
  setPage(page: JobsPageKind): void;
  setGroup(group: string | null): void;
}

export const useWebhooksView = create<WebhooksView>((set) => ({
  page: 'jobs',
  group: null,
  setPage: (page) => set({ page }),
  setGroup: (group) => set({ group }),
}));
