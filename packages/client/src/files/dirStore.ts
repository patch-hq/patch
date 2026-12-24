// Folder listings and the changed-since-HEAD marks the tree draws (spec/14 § Files).
//
// A listing is held as the host last said it: asking for one shows what is held at once and reads it
// again in place. The host's announcements (`invalidate`) refresh only what has been looked at.

import type { HostFilesEntry } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import { api } from '../rest/endpoints/index.js';
import { fileKey, isUnder, parentOf } from './keys.js';

export interface Listing {
  /** The absolute path listed (the home folder, for a path-less ask). */
  path: string;
  parent: string | null;
  entries: HostFilesEntry[];
  /** A read has answered: the entries are the host's, not a placeholder. */
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface Marks {
  repo: boolean;
  /** Absolute paths that differ from HEAD. */
  changed: ReadonlySet<string>;
  /** The host stopped listing at its cap. */
  truncated: boolean;
}

interface DirState {
  lists: Record<string, Listing>;
  marks: Record<string, Marks>;
  /** Show the held listing of `path` and read it again. */
  list(hostId: string, path: string): Promise<void>;
  /** Read the marks under `root`, shown to the tree until the next read. */
  loadMarks(hostId: string, root: string): Promise<void>;
  /** `path` changed on the host: read again the folder holding it, and any marks over it. */
  invalidate(hostId: string, path: string): void;
  refreshAll(): void;
  _reset(): void;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const listReads = new Map<string, number>();
const markReads = new Map<string, { again: boolean }>();

export const useDirStore = createAccountStore<DirState>((set, get) => {
  const patchList = (key: string, change: Partial<Listing>): void =>
    set((s) => ({ lists: { ...s.lists, [key]: { ...s.lists[key]!, ...change } } }));

  return {
    lists: {},
    marks: {},
    async list(hostId, path) {
      const key = fileKey(hostId, path);
      const mine = (listReads.get(key) ?? 0) + 1;
      listReads.set(key, mine);
      set((s) => ({
        lists: {
          ...s.lists,
          [key]: {
            path,
            parent: null,
            entries: [],
            loaded: false,
            ...s.lists[key],
            loading: true,
            error: null,
          },
        },
      }));
      try {
        const listing = await api.hostFilesList(hostId, path);
        if (listReads.get(key) === mine) {
          patchList(key, { ...listing, loaded: true, loading: false });
        }
      } catch (err) {
        if (listReads.get(key) === mine) patchList(key, { loading: false, error: messageOf(err) });
      }
    },
    async loadMarks(hostId, root) {
      const key = fileKey(hostId, root);
      const running = markReads.get(key);
      if (running) {
        running.again = true;
        return;
      }
      const state = { again: false };
      markReads.set(key, state);
      try {
        do {
          state.again = false;
          const status = await api.hostFileStatus(hostId, root);
          set((s) => ({
            marks: {
              ...s.marks,
              [key]: {
                repo: status.repo,
                changed: new Set(status.changed ?? []),
                truncated: status.truncated === true,
              },
            },
          }));
        } while (state.again);
      } finally {
        markReads.delete(key);
      }
    },
    invalidate(hostId, path) {
      const { lists, marks } = get();
      const folders = new Set([parentOf(path), path]);
      for (const folder of folders) {
        if (lists[fileKey(hostId, folder)]) void get().list(hostId, folder);
      }
      for (const key of Object.keys(marks)) {
        const [markHost, root] = key.split('\n') as [string, string];
        if (markHost === hostId && isUnder(path, root)) void get().loadMarks(hostId, root);
      }
    },
    refreshAll() {
      const { lists, marks } = get();
      for (const l of Object.entries(lists)) void get().list(l[0].split('\n')[0]!, l[1].path);
      for (const key of Object.keys(marks)) {
        const [hostId, root] = key.split('\n') as [string, string];
        void get().loadMarks(hostId, root);
      }
    },
    _reset() {
      listReads.clear();
      markReads.clear();
      set({ lists: {}, marks: {} });
    },
  };
});
