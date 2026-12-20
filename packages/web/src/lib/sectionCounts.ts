import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSidebarStore } from '../stores/sidebarStore.js';
import { api } from '../api/rest.js';
import { useRefetchOnChatsMoved } from './chatsMoved.js';

/**
 * Loads the size of each lifecycle section (spec/04 § Section counts) into the
 * chat store and keeps it right: the server says when chats moved between
 * sections (`chats.moved`), by whichever surface or route, and the counts are
 * asked for again. The store cannot measure a section it never loaded, and the
 * counts carry no rows, so they stay cheap however many chats pile up.
 *
 * Shared by AppShell and the dev harness, so the e2e suite exercises the real
 * refetch path (the harness has no backend; specs stub `/api/chats/counts`).
 */
export function useSectionCounts(): void {
  const { error, refetch } = useQuery({
    queryKey: ['chat-counts'],
    queryFn: async () => {
      const r = await api.chatSectionCounts();
      // NO FALLBACK: `0` is a section's entire empty state, so a missing or
      // non-numeric field must not be coerced to it.
      for (const key of ['hidden', 'archived', 'snoozed', 'deleted', 'automations'] as const) {
        if (typeof r[key] !== 'number' || !Number.isFinite(r[key])) {
          throw new Error(`malformed section counts: ${JSON.stringify(r)}`);
        }
      }
      useSidebarStore.getState().setSectionCounts({
        hidden: r.hidden,
        archived: r.archived,
        snoozed: r.snoozed,
        deleted: r.deleted,
        automations: r.automations,
      });
      return r;
    },
  });
  useRefetchOnChatsMoved(() => void refetch());
  // Counts that failed to load leave the badges absent, which reads as "not
  // loaded yet" rather than "empty".
  useEffect(() => {
    if (error) console.error('section counts:', (error as Error).message);
  }, [error]);
}
