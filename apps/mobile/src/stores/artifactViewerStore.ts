import { createAccountStore, lastUsed } from '@patch/client';
import { fileKey, forgetServed, isRelayed } from '../lib/servedFile';
import { closeViewers } from '../lib/openViewers';
import type { ArtifactKey } from '../lib/pads';

/** Pages that stay loaded: the one showing and the ones looked at just before it. */
const LIVE_PAGES = 3;

/**
 * `url` is the server's bare path. `key` is set for a published artifact, which can be shared;
 * other served files have none. `page` is an HTML page, which may save its state.
 */
export interface ViewerPage {
  id: string;
  url: string;
  title: string;
  key?: ArtifactKey;
  page: boolean;
  /** Counts the loads: a new one loads the page again. */
  rev: number;
}

interface ArtifactViewerState {
  /** The pages still loaded, the last opened first: that is the one the viewer shows. */
  pages: ViewerPage[];
  isOpen: boolean;
  open(url: string, title: string, key?: ArtifactKey, page?: boolean): void;
  close(): void;
  reload(id: string): void;
  /** The system took the page's memory back: load it again if it is being looked at, else let it go. */
  gone(id: string): void;
}

export const useArtifactViewerStore = createAccountStore<ArtifactViewerState>((set, get) => ({
  pages: [],
  isOpen: false,
  open(url, title, key, page = true) {
    // A preview is a window of its own, which would hide this one.
    closeViewers();
    const id = `${page}#${fileKey(url)}`;
    const held = new Map(get().pages.map((p) => [p.id, p]));
    held.set(id, { id, url, title, page, rev: held.get(id)?.rev ?? 0, ...(key ? { key } : {}) });
    const live = lastUsed([id], [...held.keys()], LIVE_PAGES);
    set({ pages: live.map((each) => held.get(each)!), isOpen: true });
  },
  close() {
    set({ isOpen: false });
  },
  reload(id) {
    set({ pages: get().pages.map((p) => (p.id === id ? { ...p, rev: p.rev + 1 } : p)) });
  },
  gone(id) {
    const { pages, isOpen, reload } = get();
    if (isOpen && pages[0]?.id === id) reload(id);
    else set({ pages: pages.filter((p) => p.id !== id) });
  },
}));

/** A served artifact's address without its query: the same page, needing sign-in. */
export function artifactAddress(url: string): string {
  return url.split('?')[0] ?? url;
}

/**
 * The agent republished `url`'s artifact. A page on a direct route hears it from the server and
 * reloads itself; one on a relayed route is a copy held here, with no server to hear from.
 */
export function refreshArtifactViewer(url: string): void {
  forgetServed(url);
  if (!isRelayed()) return;
  const { pages, reload } = useArtifactViewerStore.getState();
  for (const p of pages) if (fileKey(p.url) === fileKey(url)) reload(p.id);
}
