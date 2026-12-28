// Searching one host's files from Open a file (spec/02 § Searching): names first, then lines.
//
// Typing restarts both searches after a short pause; they run side by side in the search store.

import { useSearchStore } from '@patch/client';
import type { HostSearchMatch } from '@patch/wire';
import React from 'react';

const TYPING_PAUSE_MS = 250;

export interface FileSearch {
  /** Paths relative to `root`, or absolute for a project outside it; the matches under `first` ahead of the rest. */
  names: string[];
  folders: string[];
  lines: HostSearchMatch[];
  searching: boolean;
  truncated: boolean;
  error: string | null;
}

let sessions = 0;

/** `first`: the folder (the chat's project) whose matches the host puts before every other. */
export function useFileSearch(
  hostId: string,
  root: string | null,
  first: string | undefined,
  query: string,
): FileSearch {
  const { names, content } = useSearchStore();
  const session = React.useRef(`names-${Date.now().toString(36)}-${sessions++}`);
  const started = React.useRef(false);
  const text = query.trim();
  const active = root !== null && text !== '' && !text.startsWith('/') && !text.startsWith('~');

  React.useEffect(() => {
    if (!active) {
      useSearchStore.getState().cancel();
      return;
    }
    const timer = setTimeout(() => {
      started.current = true;
      const search = useSearchStore.getState();
      search.start({
        hostId,
        root,
        kind: 'names',
        query: text,
        indexId: session.current,
        folders: true,
        outsideProjects: true,
        ...(first !== undefined && { first }),
      });
      search.start({ hostId, root, kind: 'content', query: text, outsideProjects: true });
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [active, hostId, root, first, text]);

  React.useEffect(() => {
    const id = session.current;
    return () => {
      if (!started.current) return;
      useSearchStore.getState().cancel();
      useSearchStore.getState().closeNames(hostId, id);
    };
  }, [hostId]);

  return {
    names: names.files,
    folders: names.folders,
    lines: content.matches,
    searching: active && !(names.done && content.done),
    truncated: names.truncated || content.truncated,
    error: names.error ?? content.error,
  };
}
