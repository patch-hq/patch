// What the Files surface shows around the files: the sidebar's mode, the host it browses and the
// ⌘P box. The files themselves are `@patch/client`'s.

import { useNavStore } from '@patch/client';
import { create } from 'zustand';

const KEY = 'patch.files.ui.v1';

export type SidebarMode = 'chats' | 'files';

interface Persisted {
  mode: SidebarMode;
  hostId: string | null;
}

function read(): Persisted {
  const raw = localStorage.getItem(KEY);
  if (raw === null) return { mode: 'chats', hostId: null };
  try {
    return { mode: 'chats', hostId: null, ...(JSON.parse(raw) as Partial<Persisted>) };
  } catch (err) {
    console.error('stored files sidebar state unreadable, dropped:', (err as Error).message);
    localStorage.removeItem(KEY);
    return { mode: 'chats', hostId: null };
  }
}

interface FilesUiState extends Persisted {
  quickOpen: boolean;
  setMode(mode: SidebarMode): void;
  toggleMode(): void;
  setHost(hostId: string): void;
  /** Show Files, rooted at `path` on `hostId`. */
  showFolder(hostId: string, path: string): void;
  setQuickOpen(open: boolean): void;
}

export const useFilesUiStore = create<FilesUiState>((set, get) => {
  const save = (next: Partial<Persisted>): void => {
    const { mode, hostId } = { ...get(), ...next };
    localStorage.setItem(KEY, JSON.stringify({ mode, hostId }));
    set(next);
  };
  return {
    ...read(),
    quickOpen: false,
    setMode: (mode) => save({ mode }),
    toggleMode: () => save({ mode: get().mode === 'files' ? 'chats' : 'files' }),
    setHost: (hostId) => save({ hostId }),
    showFolder(hostId, path) {
      useNavStore.getState().setLocation(hostId, path);
      save({ mode: 'files', hostId });
    },
    setQuickOpen: (quickOpen) => set({ quickOpen }),
  };
});
