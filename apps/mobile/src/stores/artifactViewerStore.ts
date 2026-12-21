import { create } from 'zustand';
import { forgetServed } from '../lib/servedFile';

interface ArtifactViewerState {
  artifact: { url: string; title: string } | null;
  /** Bumped when the agent republishes the open artifact, to reload it. */
  rev: number;
  open(url: string, title: string): void;
  close(): void;
}

export const useArtifactViewerStore = create<ArtifactViewerState>((set) => ({
  artifact: null,
  rev: 0,
  open(url, title) {
    set({ artifact: { url, title } });
  },
  close() {
    set({ artifact: null });
  },
}));

/** The agent republished `url`'s artifact: reload the viewer if it is showing it. */
export function refreshArtifactViewer(url: string): void {
  const { artifact, rev } = useArtifactViewerStore.getState();
  if (artifact === null) return;
  const path = (u: string): string => u.split('?')[0] ?? u;
  if (path(artifact.url) !== path(url)) return;
  forgetServed(artifact.url);
  useArtifactViewerStore.setState({ artifact: { ...artifact, url }, rev: rev + 1 });
}
