// What an open artifact's page can do with back and forward. The page is a
// cross-origin frame that reports it; the top bar's adapter (layout/tabKinds.tsx) reads it.
import { create } from 'zustand';

export interface ArtifactNav {
  canGoBack: boolean;
  canGoForward: boolean;
  go(dir: 'back' | 'forward'): void;
}

interface ArtifactNavState {
  byArtifact: Record<string, ArtifactNav>;
  set(artifactId: string, nav: ArtifactNav | null): void;
}

export const useArtifactNavStore = create<ArtifactNavState>((set) => ({
  byArtifact: {},
  set: (artifactId, nav) =>
    set((s) => {
      const { [artifactId]: _gone, ...rest } = s.byArtifact;
      return { byArtifact: nav ? { ...rest, [artifactId]: nav } : rest };
    }),
}));
