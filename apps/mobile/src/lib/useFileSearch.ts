// Searching one host's files from the Files top level (spec/02 § Searching): names first, then lines.
//
// The search store runs one search at a time, so the name matches are kept here while the line search
// takes its place. Typing restarts both after a short pause; a new query cancels the running one.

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
  const search = useSearchStore();
  const [names, setNames] = React.useState<string[]>([]);
  const session = React.useRef(`names-${Date.now().toString(36)}-${sessions++}`);
  const started = React.useRef(false);
  const text = query.trim();
  const active = root !== null && text !== '' && !text.startsWith('/') && !text.startsWith('~');

  React.useEffect(() => {
    if (!active) {
      useSearchStore.getState().cancel();
      setNames([]);
      return;
    }
    const timer = setTimeout(() => {
      setNames([]);
      useSearchStore
        .getState()
        .start({ hostId, root, kind: 'names', query: text, indexId: session.current });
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

  const request = search.request;
  React.useEffect(() => {
    if (request?.kind !== 'names' || !search.done || search.error) return;
    setNames(search.files);
    useSearchStore
      .getState()
      .start({ hostId, root: request.root, kind: 'content', query: request.query });
  }, [request, search.done, search.error, search.files, hostId]);

  const inNames = request?.kind === 'names';
  return {
    names: inNames ? search.files : names,
    lines: request?.kind === 'content' ? search.matches : [],
    searching: active && !(request?.kind === 'content' && search.done),
    truncated: search.done && search.truncated,
    error: search.error,
  };
}
