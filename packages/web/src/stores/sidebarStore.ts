import { create } from 'zustand';
import type { FolderRosterEntry, SectionCounts } from './types.js';

interface SidebarState {
  /** Every folder with a non-deleted chat, archived included (`GET /api/chats/folders`). */
  folderRoster: FolderRosterEntry[];
  /** Collapsed-section sizes; `null` until the fetch lands, because 0 is a real count. */
  sectionCounts: SectionCounts | null;
  setFolderRoster(roster: FolderRosterEntry[]): void;
  setSectionCounts(counts: SectionCounts): void;
}

export const useSidebarStore = create<SidebarState>((set) => ({
  folderRoster: [],
  sectionCounts: null,
  setFolderRoster: (folderRoster) => set({ folderRoster }),
  setSectionCounts: (sectionCounts) => set({ sectionCounts }),
}));
