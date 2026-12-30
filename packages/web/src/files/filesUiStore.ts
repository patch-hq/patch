// What the Files surface shows around the files: the sidebar's mode, the host it browses, the
// ⌘P box and the New file dialog. The files themselves are `@patch/client`'s.

import { useNavStore } from '@patch/client';
import { create } from 'zustand';
import type { Intent } from '../model/place.js';
import { useUiStore } from '../stores/uiStore.js';

const KEY = 'patch.files.ui.v1';

/** A new file being asked for: what is known so far of where it goes and what it is called. */
export interface NewFileDraft {
  /** Absent: the folder the explorer shows. */
  place?: { hostId: string; folder: string };
  name?: string;
  intent?: Intent;
}

export type SidebarMode = 'chats' | 'files';

interface Persisted {
  mode: SidebarMode;
  hostId: string | null;
  favouritesOpen: boolean;
  recentEditsOpen: boolean;
}

const DEFAULTS: Persisted = {
  mode: 'chats',
  hostId: null,
  favouritesOpen: true,
  recentEditsOpen: false,
};

function read(): Persisted {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return DEFAULTS;
  try {
    return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Persisted>) };
  } catch (err) {
    console.error('stored files sidebar state unreadable, dropped:', (err as Error).message);
    localStorage.removeItem(KEY);
    return DEFAULTS;
  }
}

interface FilesUiState extends Persisted {
  quickOpen: boolean;
  newFile: NewFileDraft | null;
  setMode(mode: SidebarMode): void;
  toggleMode(): void;
  toggleSection(section: 'favouritesOpen' | 'recentEditsOpen'): void;
  setHost(hostId: string): void;
  /** Show Files, rooted at `path` on `hostId`, opening the sidebar if it is shut. */
  showFolder(hostId: string, path: string): void;
  setQuickOpen(open: boolean): void;
  /** Open the New file dialog. */
  askNewFile(draft?: NewFileDraft): void;
  closeNewFile(): void;
}

export const useFilesUiStore = create<FilesUiState>((set, get) => {
  const save = (next: Partial<Persisted>): void => {
    const { mode, hostId, favouritesOpen, recentEditsOpen } = { ...get(), ...next };
    localStorage.setItem(KEY, JSON.stringify({ mode, hostId, favouritesOpen, recentEditsOpen }));
    set(next);
  };
  return {
    ...read(),
    quickOpen: false,
    newFile: null,
    setMode: (mode) => save({ mode }),
    toggleMode: () => save({ mode: get().mode === 'files' ? 'chats' : 'files' }),
    toggleSection: (section) => save({ [section]: !get()[section] }),
    setHost: (hostId) => save({ hostId }),
    showFolder(hostId, path) {
      useNavStore.getState().setLocation(hostId, path);
      save({ mode: 'files', hostId });
      useUiStore.getState().setSidebarCollapsed(false);
    },
    setQuickOpen: (quickOpen) => set({ quickOpen }),
    askNewFile: (newFile = {}) => set({ newFile, quickOpen: false }),
    closeNewFile: () => set({ newFile: null }),
  };
});
