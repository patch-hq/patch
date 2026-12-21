// Search over one host's files (spec/02 § Searching): file names, fuzzily, or file contents.
//
// One search runs at a time: starting another cancels the one before. Names are answered from a
// file list the host keeps for a session (`indexId`), which `closeNames` ends.

import type { HostSearchMatch, PatchHostSearchRequestEvent, WireEvent } from '@patch/wire';
import { create } from 'zustand';
import { deliveryPlatform } from '../platform.js';

export type SearchRequest = Pick<
  PatchHostSearchRequestEvent,
  'hostId' | 'root' | 'kind' | 'query' | 'caseSensitive' | 'indexId'
>;

interface SearchState {
  searchId: string | null;
  request: SearchRequest | null;
  /** `content`: the hits so far, paths relative to the root. */
  matches: HostSearchMatch[];
  /** `names`: the best matches, paths relative to the root. */
  files: string[];
  /** The host finished; `truncated` says more matched than it sent. */
  done: boolean;
  truncated: boolean;
  error: string | null;
  start(request: SearchRequest): void;
  /** Stop the running search; nothing more is heard of it. */
  cancel(): void;
  /** End a name-search session so the host drops its file list. */
  closeNames(hostId: string, indexId: string): void;
  ingest(event: WireEvent): void;
  _reset(): void;
}

const idle = (): Pick<
  SearchState,
  'searchId' | 'request' | 'matches' | 'files' | 'done' | 'truncated' | 'error'
> => ({
  searchId: null,
  request: null,
  matches: [],
  files: [],
  done: false,
  truncated: false,
  error: null,
});

let counter = 0;
const newSearchId = (): string => `search-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const useSearchStore = create<SearchState>((set, get) => ({
  ...idle(),
  start(request) {
    get().cancel();
    const searchId = newSearchId();
    set({ ...idle(), searchId, request });
    deliveryPlatform().send({ type: 'patch.host_search.request', searchId, ...request });
  },
  cancel() {
    const { searchId, done } = get();
    if (searchId !== null && !done) {
      deliveryPlatform().send({ type: 'patch.host_search.cancel', searchId });
    }
    set(idle());
  },
  closeNames(hostId, indexId) {
    deliveryPlatform().send({ type: 'patch.host_search.close', hostId, indexId });
  },
  ingest(event) {
    if (event.type === 'patch.host_search.result' && event.searchId === get().searchId) {
      set((s) => ({
        matches: event.matches ? [...s.matches, ...event.matches] : s.matches,
        files: event.files ?? s.files,
      }));
    } else if (event.type === 'patch.host_search.done' && event.searchId === get().searchId) {
      set({
        done: true,
        truncated: event.truncated === true,
        error: event.ok ? null : (event.error?.message ?? 'search failed'),
      });
    }
  },
  _reset: () => set(idle()),
}));
