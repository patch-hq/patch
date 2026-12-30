import { useEffect, useId, useRef } from 'react';
import { rankByQuery } from '../lib/skillMatch.js';
import { useHostAway } from './hostAway.js';
import { isUnder } from './keys.js';
import { useNavStore } from './places.js';
import { useSearchStore } from './searchStore.js';

/** The most rows an `@` menu lists. */
const SHOWN = 50;

export interface FileChoice {
  /** From the chat's folder, as a file token holds it: a folder's ends in `/`. */
  path: string;
  kind: 'file' | 'dir';
  name: string;
  /** The folder it is in, from the chat's folder; empty at its top. */
  folder: string;
}

export interface FileChoices {
  items: FileChoice[];
  error: string | null;
}

function choice(path: string, kind: FileChoice['kind']): FileChoice {
  const cut = path.lastIndexOf('/');
  return {
    path: kind === 'dir' ? `${path}/` : path,
    kind,
    name: path.slice(cut + 1),
    folder: path.slice(0, Math.max(cut, 0)),
  };
}

/** The host's answer, best first: what `query` names, then what it only finds along the path. */
function ranked(files: string[], folders: string[], query: string): FileChoice[] {
  const all = [...files.map((p) => choice(p, 'file')), ...folders.map((p) => choice(p, 'dir'))];
  const named = rankByQuery(all, query, (c) => c.name);
  return [...new Set([...named, ...all])].slice(0, SHOWN);
}

/**
 * What an `@` menu offers for `query` in `folder` on `hostId` (spec/14 § Composer — File references): the
 * files opened lately while the query is empty, then the host's name search. `null` while there is nothing
 * to show: no query, no recent file, or no answer yet. A new query keeps the last answer until its own comes.
 */
export function useFileChoices(
  hostId: string | null,
  folder: string,
  query: string | null,
): FileChoices | null {
  const indexId = `mention-${useId()}`;
  const names = useSearchStore((s) => s.names);
  const recents = useNavStore((s) => (hostId === null ? undefined : s.recents[hostId]));
  const away = useHostAway(hostId ?? '');
  const held = useRef<FileChoices | null>(null);
  const root = folder.length > 1 ? folder.replace(/\/+$/, '') : folder;
  const open = query !== null && hostId !== null && root !== '' && away === null;

  useEffect(() => {
    if (!open || query === '') return;
    const search = useSearchStore.getState();
    search.start({ hostId, root, kind: 'names', query, indexId, folders: true });
    return () => useSearchStore.getState().cancel();
  }, [open, hostId, root, query, indexId]);
  // The host lists the folder once per opening, so a file made since the last one is found.
  useEffect(() => {
    if (!open) return;
    return () => useSearchStore.getState().closeNames(hostId, indexId);
  }, [open, hostId, root, indexId]);

  if (query === null || !open) {
    held.current = null;
    return query !== null && away !== null ? { items: [], error: away } : null;
  }
  if (query === '') {
    const inside = (recents ?? []).filter((p) => p !== root && isUnder(p, root));
    const from = root === '/' ? 1 : root.length + 1;
    const items = inside.map((p) => choice(p.slice(from), 'file'));
    held.current = items.length > 0 ? { items, error: null } : null;
    return held.current;
  }
  const mine = names.request?.indexId === indexId && names.request.query === query;
  if (mine && (names.done || names.files.length > 0 || names.folders.length > 0)) {
    held.current = { items: ranked(names.files, names.folders, query), error: names.error };
  }
  return held.current;
}
