// Searching one host's files from the Files top level (spec/02 § Searching): names first, then lines.
//
// Typing restarts both searches after a short pause; they run side by side in the search store.

import { useSearchStore } from '@patch/client';
import type { HostSearchMatch } from '@patch/wire';
import React from 'react';

const TYPING_PAUSE_MS = 250;

export interface FileSearch {
  /** Paths relative to `root`. */
  names: string[];
  lines: HostSearchMatch[];
  searching: boolean;
  truncated: boolean;
  error: string | null;
}

let sessions = 0;

export function useFileSearch(hostId: string, root: string | null, query: string): FileSearch {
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
      search.start({ hostId, root, kind: 'names', query: text, indexId: session.current });
      search.start({ hostId, root, kind: 'content', query: text });
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [active, hostId, root, text]);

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
    lines: content.matches,
    searching: active && !(names.done && content.done),
    truncated: names.truncated || content.truncated,
    error: names.error ?? content.error,
  };
}
