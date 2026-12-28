// Where to start browsing a host, the user's favourites there, and the files opened lately.
// Favourites are synced settings (`filePins` holds folders, `favouriteFiles` files); recents and the
// remembered folder stay on this device.

import type { HostFilePlace } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import { createSignal } from '../connection/signal.js';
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

/** `from` on `hostId` was renamed to `to`, or deleted (`null`). Whoever holds paths follows it. */
export const pathsMoved = createSignal<{ hostId: string; from: string; to: string | null }>();

/**
 * Where `path` on `on` ends up when `from` on `hostId` becomes `to` (`null`: deleted): the new path, or
 * `null` when it goes. A path already at the destination goes too, as the file there is replaced.
 */
export const pathAfter =
  (hostId: string, from: string, to: string | null) =>
  (on: string, path: string): string | null => {
    if (on !== hostId) return path;
    if (to !== null && isUnder(path, to)) return null;
    if (!isUnder(path, from)) return path;
    return to === null ? null : to + path.slice(from.length);
  };

/** `from` was renamed to `to`, or deleted (`null`): the recent files, folder trail, open file tabs and favourites on it, or inside it, follow. Rejects when the favourites could not be saved. */
export async function pathMoved(hostId: string, from: string, to: string | null): Promise<void> {
  useNavStore.getState().movePaths(hostId, from, to);
  pathsMoved.emit({ hostId, from, to });
  const patch: { filePins?: ByHost; favouriteFiles?: ByHost } = {};
  for (const kind of ['dir', 'file'] as const) {
    const all = held(kind);
    const paths = all[hostId] ?? [];
    if (paths.some((p) => isUnder(p, from)))
      patch[SETTING[kind]] = { ...all, [hostId]: moved(paths, from, to) };
  }
  if (Object.keys(patch).length > 0) await usePreferencesStore.getState().update(patch);
}

/** A folder open in the Files tab and how far it is scrolled. */
export interface TrailStep {
  hostId: string;
  path: string;
  top: number;
}

interface Nav {
  recents: Record<string, string[]>;
  /** The tree's root on each host. */
  location: Record<string, string>;
  /** The folders open in each host's tree. */
  expanded: Record<string, string[]>;
  /** The folders open in the Files tab, outermost first; empty at its top level. */
  trail: TrailStep[];
  /** The host the Files top level shows. */
  host: string | null;
  /** The phone's Recently edited by agents section is unfolded. */
  recentEditsOpen: boolean;
}

interface NavState extends Nav {
  noteOpened(hostId: string, path: string): void;
  /** `from` became `to`, or went (`null`): recents and the trail follow, and the trail ends at a folder that went. */
  movePaths(hostId: string, from: string, to: string | null): void;
  /** Root the tree at `path` on `hostId`. */
  setLocation(hostId: string, path: string): void;
  setExpanded(hostId: string, paths: string[]): void;
  /** Open a folder at the end of the trail. */
  trailPush(hostId: string, path: string): void;
  /** Keep the trail up to and including `index`; -1 is the top level. */
  trailCutTo(index: number): void;
  /** Remember how far the folder at `index` is scrolled. Kept in memory until the trail next changes. */
  trailSetTop(index: number, top: number): void;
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
      trail: readTrail(nav.trail),
      host: nav.host ?? null,
      recentEditsOpen: nav.recentEditsOpen ?? false,
    };
  } catch (err) {
    console.error('stored file places unreadable, dropped:', (err as Error).message);
    platform().storage.remove(NAV_KEY);
    return NO_NAV;
  }
}

function readTrail(value: unknown): TrailStep[] {
  if (value === undefined) return [];
  const sound =
    Array.isArray(value) &&
    value.every(
      (s) =>
        typeof s?.hostId === 'string' && typeof s.path === 'string' && typeof s.top === 'number',
    );
  if (sound) return value as TrailStep[];
  console.error('stored folder trail unreadable, dropped');
  return [];
}

const NO_NAV: Nav = {
  recents: {},
  location: {},
  expanded: {},
  trail: [],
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
  movePaths(hostId, from, to) {
    const recents = {
      ...get().recents,
      [hostId]: moved(get().recents[hostId] ?? [], from, to),
    };
    const after = pathAfter(hostId, from, to);
    const gone = get().trail.findIndex((s) => after(s.hostId, s.path) === null);
    const trail = (gone < 0 ? get().trail : get().trail.slice(0, gone)).map((s) => ({
      ...s,
      path: after(s.hostId, s.path)!,
    }));
    set({ recents, trail });
    saveNav({ ...get(), recents, trail });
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
  trailPush(hostId, path) {
    const trail = [...get().trail, { hostId, path, top: 0 }];
    set({ trail });
    saveNav({ ...get(), trail });
  },
  trailCutTo(index) {
    const trail = get().trail.slice(0, index + 1);
    set({ trail });
    saveNav({ ...get(), trail });
  },
  trailSetTop(index, top) {
    set({ trail: get().trail.map((s, i) => (i === index ? { ...s, top } : s)) });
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
