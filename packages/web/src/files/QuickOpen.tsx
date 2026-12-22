import { api, useNavStore, usePlacesStore, useSearchStore } from '@patch/client';
import { FileText, Folder, Server } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { hostNameOf, usePresenceStore } from '@patch/client';
import { useFilesUiStore } from './filesUiStore.js';
import { openFile } from './openFile.js';
import { useExplorerHost, useExplorerRoot } from './explorer/useExplorer.js';

const SHOWN = 50;
const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const absolute = (root: string, relative: string): string =>
  `${root === '/' ? '' : root}/${relative}`;

interface Hit {
  key: string;
  path: string;
  title: string;
  sub: string;
  line?: number;
}

/** What a typed absolute path means: open the file, or show the folder. */
async function openTyped(hostId: string, typed: string, home: string): Promise<void> {
  const path = typed.startsWith('~') ? home + typed.slice(1) : typed;
  try {
    await api.hostFilesList(hostId, path);
    useFilesUiStore.getState().showFolder(hostId, path);
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'not_a_directory')
      openFile(hostId, path);
    else throw err;
  }
}

function useHits(hostId: string, root: string, query: string, lines: boolean): Hit[] {
  const search = useSearchStore();
  const recents = useNavStore((s) => s.recents[hostId]);
  const indexId = useRef(`quick-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    if (query === '' || query.startsWith('/') || query.startsWith('~')) {
      useSearchStore.getState().cancel();
      return;
    }
    useSearchStore.getState().start({
      hostId,
      root,
      kind: lines ? 'content' : 'names',
      query,
      ...(lines ? {} : { indexId: indexId.current }),
    });
  }, [hostId, root, query, lines]);
  useEffect(() => {
    const id = indexId.current;
    return () => {
      useSearchStore.getState().cancel();
      useSearchStore.getState().closeNames(hostId, id);
    };
  }, [hostId]);

  return useMemo(() => {
    if (query === '') {
      return (recents ?? []).map((path) => ({ key: path, path, title: base(path), sub: path }));
    }
    if (lines) {
      return search.matches.slice(0, SHOWN).map((m) => ({
        key: `${m.path}:${m.line}:${m.column}`,
        path: absolute(root, m.path),
        title: m.preview.trim(),
        sub: `${m.path}:${m.line}`,
        line: m.line,
      }));
    }
    return search.files.slice(0, SHOWN).map((rel) => ({
      key: rel,
      path: absolute(root, rel),
      title: base(rel),
      sub: rel,
    }));
  }, [query, lines, recents, search.matches, search.files, root]);
}

function Box({
  hostId,
  root,
  close,
}: {
  hostId: string;
  root: string;
  close: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [lines, setLines] = useState(false);
  const [at, setAt] = useState(0);
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? '/');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId));
  const { truncated, error } = useSearchStore();
  const hits = useHits(hostId, root, query, lines);
  const typedPath = query.startsWith('/') || query.startsWith('~');

  const choose = (hit: Hit | undefined): void => {
    if (typedPath) {
      void openTyped(hostId, query, home).then(close, (err: unknown) =>
        console.error('open path failed:', err),
      );
      return;
    }
    if (!hit) return;
    openFile(hostId, hit.path, hit.line === undefined ? {} : { line: hit.line });
    close();
  };

  return (
    <>
      <div className="fx-scrim" onClick={close} />
      <div className="fx-pal" role="dialog" aria-label="Find a file" data-testid="quick-open">
        <div className="fx-pal-in">
          <input
            autoFocus
            data-testid="quick-open-input"
            placeholder="File name, a line of text, or a path"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              else if (e.key === 'Enter') choose(hits[at]);
              else if (e.key === 'ArrowDown') setAt((n) => Math.min(n + 1, hits.length - 1));
              else if (e.key === 'ArrowUp') setAt((n) => Math.max(n - 1, 0));
              else if (e.key === 'Tab') {
                e.preventDefault();
                setLines((v) => !v);
              }
            }}
          />
          <button
            type="button"
            className="scope"
            data-testid="quick-open-mode"
            onClick={() => setLines((v) => !v)}
          >
            {lines ? 'Lines' : 'Names'}
          </button>
          <span className="scope" data-testid="quick-open-scope">
            <Server size={12} aria-hidden />
            {hostName}
          </span>
        </div>
        {typedPath ? (
          <div className="fx-pal-list">
            <button
              type="button"
              className="fx-pal-row on"
              data-testid="quick-open-path"
              onClick={() => choose(undefined)}
            >
              <Folder size={14} aria-hidden />
              Open <code>{query}</code>
            </button>
          </div>
        ) : (
          <div className="fx-pal-list">
            <div className="fx-pal-sec">{query === '' ? 'Recent' : lines ? 'Lines' : 'Files'}</div>
            {hits.map((hit, i) => (
              <button
                key={hit.key}
                type="button"
                className={`fx-pal-row${i === at ? ' on' : ''}`}
                data-testid="quick-open-hit"
                onClick={() => choose(hit)}
              >
                <FileText size={14} aria-hidden />
                <span>{hit.title}</span>
                <span className="sub">{hit.sub}</span>
              </button>
            ))}
            {truncated ? (
              <div className="fx-pal-sec" data-testid="quick-open-more">
                More results than shown — narrow the search
              </div>
            ) : null}
            {error ? (
              <div className="fx-pal-sec" role="alert">
                {error}
              </div>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}

/** ⌘P: a file name, a line of text, or a typed path, under the explorer's root (spec/14 § Find). */
export function QuickOpen(): JSX.Element | null {
  const open = useFilesUiStore((s) => s.quickOpen);
  const hostId = useExplorerHost();
  const root = useExplorerRoot(hostId);
  if (!open || !hostId || !root) return null;
  return createPortal(
    <Box
      hostId={hostId}
      root={root}
      close={() => useFilesUiStore.getState().setQuickOpen(false)}
    />,
    document.body,
  );
}
