import { createAccountStore } from '@patch/client';
import { forgetServed } from '../lib/servedFile';
import type { ArtifactKey } from '../lib/pads';

interface ArtifactViewerState {
  /**
   * `url` is the server's bare path. `key` is set for a published artifact, which can be shared;
   * other served files have none. `page` is an HTML page, which may save its state.
   */
  artifact: { url: string; title: string; key?: ArtifactKey; page: boolean } | null;
  /** Bumped when the agent republishes the open artifact, to reload it. */
  rev: number;
  open(url: string, title: string, key?: ArtifactKey, page?: boolean): void;
  close(): void;
}

export const useArtifactViewerStore = createAccountStore<ArtifactViewerState>((set) => ({
  artifact: null,
  rev: 0,
  open(url, title, key, page = true) {
    set({ artifact: { url, title, page, ...(key ? { key } : {}) } });
  },
  close() {
    set({ artifact: null });
  },
}));

/** A served artifact's address without its query: the same page, needing sign-in. */
export function artifactAddress(url: string): string {
  return url.split('?')[0] ?? url;
}

/** The agent republished `url`'s artifact: reload the viewer if it is showing it. */
export function refreshArtifactViewer(url: string): void {
  const { artifact, rev } = useArtifactViewerStore.getState();
  if (artifact === null) return;
  if (artifactAddress(artifact.url) !== artifactAddress(url)) return;
  forgetServed(artifact.url);
  useArtifactViewerStore.setState({ artifact: { ...artifact, url }, rev: rev + 1 });
}
