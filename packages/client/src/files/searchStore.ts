// Search over one host's files (spec/02 § Searching): file names, fuzzily, or file contents.
//
// A name search and a content search run side by side; starting one cancels the one of its own kind
// before it. Names are answered from a file list the host keeps for a session (`indexId`), which
// `closeNames` ends.

import type { HostSearchMatch, PatchHostSearchRequestEvent, WireEvent } from '@patch/wire';
import { createAccountStore } from '../stores/accountStore.js';
import { deliveryPlatform } from '../platform.js';

export type SearchRequest = Pick<
  PatchHostSearchRequestEvent,
  'hostId' | 'root' | 'kind' | 'query' | 'caseSensitive' | 'indexId'
>;

export type SearchEvent = Extract<
  WireEvent,
  { type: 'patch.host_search.result' | 'patch.host_search.done' }
>;

export type SearchKind = SearchRequest['kind'];

interface Search {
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
}

interface SearchState {
  names: Search;
  content: Search;
  start(request: SearchRequest): void;
  /** Stop the running searches; nothing more is heard of them. */
  cancel(): void;
  /** End a name-search session so the host drops its file list. */
  closeNames(hostId: string, indexId: string): void;
  ingest(event: SearchEvent): void;
  _reset(): void;
}

const idle = (): Search => ({
  searchId: null,
  request: null,
  matches: [],
  files: [],
  done: false,
  truncated: false,
  error: null,
});

const KINDS: readonly SearchKind[] = ['names', 'content'];

let counter = 0;
const newSearchId = (): string => `search-${Date.now().toString(36)}-${(counter++).toString(36)}`;

function stop({ searchId, done }: Search): void {
  if (searchId !== null && !done) {
    deliveryPlatform().send({ type: 'patch.host_search.cancel', searchId });
  }
}

export const useSearchStore = createAccountStore<SearchState>((set, get) => ({
  names: idle(),
  content: idle(),
  start(request) {
    stop(get()[request.kind]);
    const searchId = newSearchId();
    set({ [request.kind]: { ...idle(), searchId, request } });
    deliveryPlatform().send({ type: 'patch.host_search.request', searchId, ...request });
  },
  cancel() {
    for (const kind of KINDS) stop(get()[kind]);
    set({ names: idle(), content: idle() });
  },
  closeNames(hostId, indexId) {
    deliveryPlatform().send({ type: 'patch.host_search.close', hostId, indexId });
  },
  ingest(event) {
    const kind = KINDS.find((k) => get()[k].searchId === event.searchId);
    if (kind === undefined) return;
    const current = get()[kind];
    if (event.type === 'patch.host_search.result') {
      set({
        [kind]: {
          ...current,
          matches: event.matches ? [...current.matches, ...event.matches] : current.matches,
          files: event.files ?? current.files,
        },
      });
    } else {
      set({
        [kind]: {
          ...current,
          done: true,
          truncated: event.truncated === true,
          error: event.ok ? null : (event.error?.message ?? 'search failed'),
        },
      });
    }
  },
  _reset: () => set({ names: idle(), content: idle() }),
}));
