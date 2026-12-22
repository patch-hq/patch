// Where to start browsing a host, the folders the user pinned there, and the files opened lately.
// Pins are the synced `filePins` setting; recents and the remembered folder stay on this device.

import type { HostFilePlace } from '@patch/wire';
import { create } from 'zustand';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

export const RECENT_FILES_MAX = 30;
const NAV_KEY = 'patch.files.nav.v1';

interface PlacesState {
  byHost: Record<string, { home: string; places: HostFilePlace[] }>;
  /** Show the held places of `hostId` and read them again. */
  load(hostId: string): Promise<void>;
  _reset(): void;
}

export const usePlacesStore = create<PlacesState>((set) => ({
  byHost: {},
  async load(hostId) {
    const answer = await api.hostFilePlaces(hostId);
    set((s) => ({ byHost: { ...s.byHost, [hostId]: answer } }));
  },
  _reset: () => set({ byHost: {} }),
}));

const EMPTY: readonly string[] = [];

/** The paths pinned on `hostId`, in the order the user keeps them. */
export function pinsOf(
  pins: Readonly<Record<string, readonly string[]>> | undefined,
  hostId: string,
): readonly string[] {
  return pins?.[hostId] ?? EMPTY;
}

export function usePins(hostId: string): readonly string[] {
  return usePreferencesStore((s) => pinsOf(s.preferences?.filePins, hostId));
}

/** Pin or unpin `path` on `hostId`. Rejects when the setting could not be saved. */
export async function setPinned(hostId: string, path: string, pinned: boolean): Promise<void> {
  const all = usePreferencesStore.getState().preferences?.filePins ?? {};
  const held = pinsOf(all, hostId);
  if (held.includes(path) === pinned) return;
  const next = pinned ? [...held, path] : held.filter((p) => p !== path);
  await usePreferencesStore.getState().update({ filePins: { ...all, [hostId]: next } });
}

/** The folder or file a surface was last showing; the Files tab reopens there. */
export interface LastShown {
  hostId: string;
  path: string;
  kind: 'dir' | 'file';
}

interface Nav {
  recents: Record<string, string[]>;
  /** The tree's root on each host. */
  location: Record<string, string>;
  /** The folders open in each host's tree. */
  expanded: Record<string, string[]>;
  last: LastShown | null;
  /** The host the Files top level shows. */
  host: string | null;
}

interface NavState extends Nav {
  noteOpened(hostId: string, path: string): void;
  /** Root the tree at `path` on `hostId`. */
  setLocation(hostId: string, path: string): void;
  setExpanded(hostId: string, paths: string[]): void;
  /** The screen to reopen; null once the user is back at the top level. */
  setLast(last: LastShown | null): void;
  setHost(hostId: string): void;
  _reset(): void;
}

function readNav(): Nav {
  const raw = platform().storage.getString(NAV_KEY);
  if (raw === undefined) return { recents: {}, location: {}, expanded: {}, last: null, host: null };
  try {
    const nav = JSON.parse(raw) as Partial<Nav>;
    return {
      recents: nav.recents ?? {},
      location: nav.location ?? {},
      expanded: nav.expanded ?? {},
      last: nav.last ?? null,
      host: nav.host ?? null,
    };
  } catch (err) {
    console.error('stored file places unreadable, dropped:', (err as Error).message);
    platform().storage.remove(NAV_KEY);
    return { recents: {}, location: {}, expanded: {}, last: null, host: null };
  }
}

const saveNav = (nav: Nav): void => platform().storage.set(NAV_KEY, JSON.stringify(nav));

export const useNavStore = create<NavState>((set, get) => ({
  recents: {},
  location: {},
  expanded: {},
  last: null,
  host: null,
  noteOpened(hostId, path) {
    const held = get().recents[hostId] ?? [];
    const recents = {
      ...get().recents,
      [hostId]: [path, ...held.filter((p) => p !== path)].slice(0, RECENT_FILES_MAX),
    };
    set({ recents });
    saveNav({ ...get(), recents });
  },
  setLocation(hostId, path) {
    const location = { ...get().location, [hostId]: path };
    set({ location });
    saveNav({ ...get(), location });
  },
  setExpanded(hostId, paths) {
    const expanded = { ...get().expanded, [hostId]: paths };
    set({ expanded });
    saveNav({ ...get(), expanded });
  },
  setLast(last) {
    set({ last });
    saveNav({ ...get(), last });
  },
  setHost(host) {
    set({ host });
    saveNav({ ...get(), host });
  },
  _reset: () => set({ recents: {}, location: {}, expanded: {}, last: null, host: null }),
}));

/** Load what this device kept of recents and folders; call once the platform is configured. */
export function restoreNav(): void {
  useNavStore.setState(readNav());
}
