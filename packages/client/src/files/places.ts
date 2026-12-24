// Where to start browsing a host, the user's favourites there, and the files opened lately.
// Favourites are synced settings (`filePins` holds folders, `favouriteFiles` files); recents and the
// remembered folder stay on this device.

import type { HostFilePlace } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import { platform } from '../platform.js';
import { api } from '../rest/endpoints/index.js';
import { isUnder } from './keys.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

export const RECENT_FILES_MAX = 30;
const NAV_KEY = 'patch.files.nav.v1';

interface PlacesState {
  byHost: Record<string, { home: string; places: HostFilePlace[] }>;
  /** Show the held places of `hostId` and read them again. */
  load(hostId: string): Promise<void>;
  _reset(): void;
}

export const usePlacesStore = createAccountStore<PlacesState>((set) => ({
  byHost: {},
  async load(hostId) {
    const answer = await api.hostFilePlaces(hostId);
    set((s) => ({ byHost: { ...s.byHost, [hostId]: answer } }));
  },
  _reset: () => set({ byHost: {} }),
}));

export type FavouriteKind = 'dir' | 'file';
type ByHost = Record<string, string[]>;

const SETTING = { dir: 'filePins', file: 'favouriteFiles' } as const;
const EMPTY: readonly string[] = [];

const held = (kind: FavouriteKind): ByHost =>
  usePreferencesStore.getState().preferences?.[SETTING[kind]] ?? {};

/** The favourite folders or files on `hostId`, in the order the user added them. */
export function useFavourites(hostId: string, kind: FavouriteKind): readonly string[] {
  return usePreferencesStore((s) => s.preferences?.[SETTING[kind]]?.[hostId] ?? EMPTY);
}

/** Add or remove a favourite on `hostId`. Rejects when the setting could not be saved. */
export async function setFavourite(
  hostId: string,
  path: string,
  kind: FavouriteKind,
  on: boolean,
): Promise<void> {
  const all = held(kind);
  const paths = all[hostId] ?? [];
  if (paths.includes(path) === on) return;
  const next = on ? [...paths, path] : paths.filter((p) => p !== path);
  await usePreferencesStore.getState().update({ [SETTING[kind]]: { ...all, [hostId]: next } });
}

/** `paths` once `from` became `to`, or went (`null`), with everything inside it. */
const moved = (paths: readonly string[], from: string, to: string | null): string[] => [
  ...new Set(
    paths.flatMap((p) =>
      !isUnder(p, from) ? [p] : to === null ? [] : [to + p.slice(from.length)],
    ),
  ),
];

/** `from` was renamed to `to`, or deleted (`null`): the recent files and favourites on it, or inside it, follow. Rejects when the favourites could not be saved. */
export async function pathMoved(hostId: string, from: string, to: string | null): Promise<void> {
  useNavStore.getState().moveRecents(hostId, from, to);
  const patch: { filePins?: ByHost; favouriteFiles?: ByHost } = {};
  for (const kind of ['dir', 'file'] as const) {
    const all = held(kind);
    const paths = all[hostId] ?? [];
    if (paths.some((p) => isUnder(p, from)))
      patch[SETTING[kind]] = { ...all, [hostId]: moved(paths, from, to) };
  }
  if (Object.keys(patch).length > 0) await usePreferencesStore.getState().update(patch);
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
  /** The phone's Recently edited by agents section is unfolded. */
  recentEditsOpen: boolean;
}

interface NavState extends Nav {
  noteOpened(hostId: string, path: string): void;
  moveRecents(hostId: string, from: string, to: string | null): void;
  /** Root the tree at `path` on `hostId`. */
  setLocation(hostId: string, path: string): void;
  setExpanded(hostId: string, paths: string[]): void;
  /** The screen to reopen; null once the user is back at the top level. */
  setLast(last: LastShown | null): void;
  setHost(hostId: string): void;
  setRecentEditsOpen(open: boolean): void;
  _reset(): void;
}

function readNav(): Nav {
  const raw = platform().storage.getString(NAV_KEY);
  if (raw === undefined) return NO_NAV;
  try {
    const nav = JSON.parse(raw) as Partial<Nav>;
    return {
      recents: nav.recents ?? {},
      location: nav.location ?? {},
      expanded: nav.expanded ?? {},
      last: nav.last ?? null,
      host: nav.host ?? null,
      recentEditsOpen: nav.recentEditsOpen ?? false,
    };
  } catch (err) {
    console.error('stored file places unreadable, dropped:', (err as Error).message);
    platform().storage.remove(NAV_KEY);
    return NO_NAV;
  }
}

const NO_NAV: Nav = {
  recents: {},
  location: {},
  expanded: {},
  last: null,
  host: null,
  recentEditsOpen: false,
};

const saveNav = (nav: Nav): void => platform().storage.set(NAV_KEY, JSON.stringify(nav));

export const useNavStore = createAccountStore<NavState>((set, get) => ({
  ...NO_NAV,
  noteOpened(hostId, path) {
    const paths = get().recents[hostId] ?? [];
    const recents = {
      ...get().recents,
      [hostId]: [path, ...paths.filter((p) => p !== path)].slice(0, RECENT_FILES_MAX),
    };
    set({ recents });
    saveNav({ ...get(), recents });
  },
  moveRecents(hostId, from, to) {
    const recents = {
      ...get().recents,
      [hostId]: moved(get().recents[hostId] ?? [], from, to),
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
  setRecentEditsOpen(recentEditsOpen) {
    set({ recentEditsOpen });
    saveNav({ ...get(), recentEditsOpen });
  },
  _reset: () => set(NO_NAV),
}));

/** Load what this device kept of recents and folders; call once the platform is configured. */
export function restoreNav(): void {
  useNavStore.setState(readNav());
}
