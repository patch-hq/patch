import {
  absolutePath,
  api,
  newFilePlace,
  useNavStore,
  usePlacesStore,
  useSearchStore,
} from '@patch/client';
import { isPathQuery, shortHomePath } from '@patch/wire';
import { FilePlus, FileText, Folder, Server, type LucideIcon } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { useHostName } from '@patch/client';
import { useFilesUiStore } from './filesUiStore.js';
import { openFile } from './openFile.js';
import { pathErrorText } from './typedPath.js';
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

/** One line of the list: something found, or something to do with what was typed. */
interface Row {
  key: string;
  title: string;
  sub?: string;
  icon: LucideIcon;
  testId: string;
  run(): void;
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
    if (query === '' || isPathQuery(query)) {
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
  const hostName = useHostName(hostId);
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
  const typedPath = isPathQuery(query);
  const target = typedPath ? absolutePath(query, home) : null;
  const [openError, setOpenError] = useState<string | null>(null);

  const rows: Row[] = hits.map((hit) => ({
    ...hit,
    icon: FileText,
    testId: 'quick-open-hit',
    run: () => {
      openFile(hostId, hit.path, hit.line === undefined ? {} : { line: hit.line });
      close();
    },
  }));
  if (target !== null) {
    rows.push({
      key: 'path',
      title: `Open ${target}`,
      icon: Folder,
      testId: 'quick-open-path',
      run: () =>
        void openTyped(hostId, target).then(close, (err: unknown) =>
          setOpenError(pathErrorText(err)),
        ),
    });
  }
  // Under a search it waits for the answer, so it never takes the place of a match still to come.
  const answered = query === '' || typedPath || (names.done && content.done);
  const place = answered ? newFilePlace(query, root, home) : null;
  if (place !== null) {
    rows.push({
      key: 'new',
      title: `New file ${place.name}`.trim(),
      ...(query === '' ? {} : { sub: shortHomePath(place.folder) }),
      icon: FilePlus,
      testId: 'quick-open-new',
      run: () =>
        useFilesUiStore
          .getState()
          .askNewFile({ place: { hostId, folder: place.folder }, name: place.name }),
    });
  }
  const headed = new Map(
    sections.flatMap(([title, [first]]) => (first ? [[first.key, title]] : [])),
  );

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
              else if (e.key === 'Enter') {
                // Else the same press goes on to submit the New file dialog it opened.
                e.preventDefault();
                rows[at]?.run();
              } else if (e.key === 'ArrowDown') setAt((n) => Math.min(n + 1, rows.length - 1));
              else if (e.key === 'ArrowUp') setAt((n) => Math.max(n - 1, 0));
            }}
          />
          <span className="tag" data-testid="quick-open-scope">
            <Server size={12} aria-hidden />
            {hostName}
          </span>
        </div>
        <div className="fx-pal-list">
          {rows.map((row, i) => (
            <Fragment key={row.key}>
              {headed.has(row.key) ? <div className="fx-pal-sec">{headed.get(row.key)}</div> : null}
              {row.key === 'new' && hits.length > 0 ? <div className="fx-pal-rule" /> : null}
              <button
                type="button"
                className={`fx-pal-row${i === at ? ' on' : ''}`}
                data-testid={row.testId}
                onClick={row.run}
              >
                <row.icon size={14} aria-hidden />
                <span>{row.title}</span>
                {row.sub === undefined ? null : <span className="sub">{row.sub}</span>}
              </button>
            </Fragment>
          ))}
          {truncated ? (
            <div className="fx-pal-sec" data-testid="quick-open-more">
              More results than shown — narrow the search
            </div>
          ) : null}
          {openError ? (
            <div className="fx-pal-sec" role="alert" data-testid="quick-open-error">
              {openError}
            </div>
          ) : null}
          {error ? (
            <div className="fx-pal-sec" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** ⌘P: a file name, a line of text, or a typed path, under its host's tree root, or a new file there (spec/14 § Find). */
export function QuickOpen(): JSX.Element | null {
  const open = useFilesUiStore((s) => s.quickOpen);
  // Nothing is read for ⌘P until it opens.
  return open ? <OpenQuickOpen on={open.hostId} /> : null;
}

function OpenQuickOpen({ on }: { on: string | undefined }): JSX.Element | null {
  const explorerHost = useExplorerHost();
  const hostId = on ?? explorerHost;
  const root = useExplorerRoot(hostId);
  if (!hostId || !root) return null;
  return createPortal(
    <Box hostId={hostId} root={root} close={() => useFilesUiStore.getState().closeQuickOpen()} />,
    document.body,
  );
}
