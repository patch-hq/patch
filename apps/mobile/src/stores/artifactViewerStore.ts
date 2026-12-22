import { create } from 'zustand';
import { forgetServed } from '../lib/servedFile';
import type { ArtifactKey } from '../lib/pads';

interface ArtifactViewerState {
  /** `key` is set for a published artifact, which can be shared; other served files have none. */
  artifact: { url: string; title: string; key?: ArtifactKey } | null;
  /** Bumped when the agent republishes the open artifact, to reload it. */
  rev: number;
  open(url: string, title: string, key?: ArtifactKey): void;
  close(): void;
}

export const useArtifactViewerStore = create<ArtifactViewerState>((set) => ({
  artifact: null,
  rev: 0,
  open(url, title, key) {
    set({ artifact: { url, title, ...(key ? { key } : {}) } });
  },
  close() {
    set({ artifact: null });
  },
}));

/** A served artifact's address without its signed query: the same page, needing sign-in. */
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
