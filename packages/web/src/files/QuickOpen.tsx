import { api, useNavStore, usePlacesStore, useSearchStore } from '@patch/client';
import { FileText, Folder, Server } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { hostNameOf, usePresenceStore } from '@patch/client';
import { useFilesUiStore } from './filesUiStore.js';
import { openFile } from './openFile.js';
import { normalizeTypedPath, pathErrorText } from './typedPath.js';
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
async function openTyped(hostId: string, path: string): Promise<void> {
  try {
    await api.hostFilesList(hostId, path);
    useFilesUiStore.getState().showFolder(hostId, path);
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'not_a_directory')
      openFile(hostId, path);
    else throw err;
  }
}

interface Hits {
  recent: Hit[];
  names: Hit[];
  lines: Hit[];
}

function useHits(hostId: string, root: string, query: string): Hits {
  const { names, content } = useSearchStore();
  const recents = useNavStore((s) => s.recents[hostId]);
  const indexId = useRef(`quick-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    if (query === '' || query.startsWith('/') || query.startsWith('~')) {
      useSearchStore.getState().cancel();
      return;
    }
    const search = useSearchStore.getState();
    search.start({ hostId, root, kind: 'names', query, indexId: indexId.current });
    search.start({ hostId, root, kind: 'content', query });
  }, [hostId, root, query]);
  useEffect(() => {
    const id = indexId.current;
    return () => {
      useSearchStore.getState().cancel();
      useSearchStore.getState().closeNames(hostId, id);
    };
  }, [hostId]);

  return useMemo(
    () => ({
      recent:
        query === ''
          ? (recents ?? []).map((path) => ({ key: path, path, title: base(path), sub: path }))
          : [],
      names: names.files.slice(0, SHOWN).map((rel) => ({
        key: rel,
        path: absolute(root, rel),
        title: base(rel),
        sub: rel,
      })),
      lines: content.matches.slice(0, SHOWN).map((m) => ({
        key: `${m.path}:${m.line}:${m.column}`,
        path: absolute(root, m.path),
        title: m.preview.trim(),
        sub: `${m.path}:${m.line}`,
        line: m.line,
      })),
    }),
    [query, recents, names.files, content.matches, root],
  );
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
  const [at, setAt] = useState(0);
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? '/');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId));
  const { names, content } = useSearchStore();
  const truncated = names.truncated || content.truncated;
  const error = names.error ?? content.error;
  const { recent, names: nameHits, lines } = useHits(hostId, root, query);
  const sections: [string, Hit[]][] = [
    ['Recent', recent],
    ['Files', nameHits],
    ['Lines', lines],
  ];
  const hits = sections.flatMap(([, group]) => group);
  const typedPath = query.startsWith('/') || query.startsWith('~');
  const target = typedPath ? normalizeTypedPath(query, home) : null;
  const [openError, setOpenError] = useState<string | null>(null);

  const choose = (hit: Hit | undefined): void => {
    if (typedPath) {
      if (target === null) return;
      void openTyped(hostId, target).then(close, (err: unknown) =>
        setOpenError(pathErrorText(err)),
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
              setOpenError(null);
              setAt(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              else if (e.key === 'Enter') choose(hits[at]);
              else if (e.key === 'ArrowDown') setAt((n) => Math.min(n + 1, hits.length - 1));
              else if (e.key === 'ArrowUp') setAt((n) => Math.max(n - 1, 0));
            }}
          />
          <span className="tag" data-testid="quick-open-scope">
            <Server size={12} aria-hidden />
            {hostName}
          </span>
        </div>
        {typedPath ? (
          <div className="fx-pal-list">
            {target !== null ? (
              <button
                type="button"
                className="fx-pal-row on"
                data-testid="quick-open-path"
                onClick={() => choose(undefined)}
              >
                <Folder size={14} aria-hidden />
                Open <code>{target}</code>
              </button>
            ) : null}
            {openError ? (
              <div className="fx-pal-sec" role="alert" data-testid="quick-open-error">
                {openError}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="fx-pal-list">
            {sections.map(([title, group]) =>
              group.length === 0 ? null : (
                <Fragment key={title}>
                  <div className="fx-pal-sec">{title}</div>
                  {group.map((hit) => (
                    <button
                      key={hit.key}
                      type="button"
                      className={`fx-pal-row${hits.indexOf(hit) === at ? ' on' : ''}`}
                      data-testid="quick-open-hit"
                      onClick={() => choose(hit)}
                    >
                      <FileText size={14} aria-hidden />
                      <span>{hit.title}</span>
                      <span className="sub">{hit.sub}</span>
                    </button>
                  ))}
                </Fragment>
              ),
            )}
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
  // Nothing is read for ⌘P until it opens.
  return open ? <OpenQuickOpen /> : null;
}

function OpenQuickOpen(): JSX.Element | null {
  const hostId = useExplorerHost();
  const root = useExplorerRoot(hostId);
  if (!hostId || !root) return null;
  return createPortal(
    <Box
      hostId={hostId}
      root={root}
      close={() => useFilesUiStore.getState().setQuickOpen(false)}
    />,
    document.body,
  );
}
