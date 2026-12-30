import { fileKey, useDirStore, useFavourites, useHostAway, useRetryView } from '@patch/client';
import { ChevronDown, ChevronRight, File, Folder } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../../components/ContextMenu.js';
import { LoadState } from '../../components/LoadState.js';
import { focusedRef } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useFilesUiStore } from '../filesUiStore.js';
import { openFile } from '../openFile.js';
import { favouriteItem } from './favouriteItem.js';
import { useEditingPaths } from './useExplorer.js';
import { newFolder, remove, rename } from './rowActions.js';
import { toggleFolder, useExpanded, useTreeRows, type TreeRow } from './useTreeRows.js';

const ROW_HEIGHT = 28;
const OVERSCAN = 12;

function useChangedMarks(hostId: string, root: string): ReadonlySet<string> {
  useEffect(() => {
    void useDirStore.getState().loadMarks(hostId, root);
  }, [hostId, root]);
  const marks = useDirStore((s) => s.marks[fileKey(hostId, root)]);
  return useMemo(() => {
    const out = new Set<string>();
    for (const path of marks?.changed ?? []) {
      for (
        let at = path;
        at.length > root.length && !out.has(at);
        at = at.slice(0, at.lastIndexOf('/'))
      ) {
        out.add(at);
      }
    }
    return out;
  }, [marks, root]);
}

function rowMenu(hostId: string, row: TreeRow, favourite: boolean): ContextMenuItem[] {
  const folder =
    row.type === 'dir' ? row.path : row.path.slice(0, row.path.lastIndexOf('/')) || '/';
  const item = (id: string, label: string, run: () => void, danger = false): ContextMenuItem => ({
    id,
    label,
    icon: null,
    run,
    danger,
  });
  return [
    ...(row.type === 'dir' || row.type === 'file'
      ? [favouriteItem(hostId, row.path, row.type, favourite)]
      : []),
    item('new-file', 'New file', () =>
      useFilesUiStore.getState().askNewFile({ place: { hostId, folder } }),
    ),
    item('new-folder', 'New folder', () => void newFolder(hostId, folder)),
    item('rename', 'Rename', () => void rename(hostId, row.path)),
    item('delete', 'Delete', () => void remove(hostId, row.path), true),
  ];
}

/** The folder's rows, only those in view drawn: a folder of ten thousand entries costs a screenful. */
export function FileTree({ hostId, root }: { hostId: string; root: string }): JSX.Element {
  const expanded = useExpanded(hostId);
  const rows = useTreeRows(hostId, root, expanded);
  const changed = useChangedMarks(hostId, root);
  const editing = useEditingPaths(hostId);
  const folders = useFavourites(hostId, 'dir');
  const files = useFavourites(hostId, 'file');
  const listing = useDirStore((s) => s.lists[fileKey(hostId, root)]);
  const { view: listed, retry } = useRetryView(
    {
      hasValue: listing?.loaded === true,
      pending: !listing || listing.loading,
      error: listing?.error ?? null,
    },
    () => useDirStore.getState().list(hostId, root),
  );
  const away = useHostAway(hostId);
  const current = useLayoutStore((s) => {
    const ref = focusedRef(s);
    return ref.kind === 'file' && ref.hostId === hostId ? ref.path : null;
  });
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const menu = useContextMenu();
  const [menuRow, setMenuRow] = useState<TreeRow | null>(null);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = (): void => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      resize.disconnect();
    };
  }, []);

  const first = Math.max(0, Math.floor(view.top / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW_HEIGHT) + OVERSCAN);

  // The row the keys act on. Only the rows in view are drawn, so the tree itself holds the focus.
  const [cursor, setCursor] = useState<string | null>(null);
  const at = rows.findIndex((r) => r.path === cursor);
  const treeId = useId();
  const rowId = (index: number): string => `${treeId}-${index}`;

  const moveTo = (index: number): void => {
    const row = rows[index];
    const el = scroller.current;
    if (!row || !el) return;
    setCursor(row.path);
    const top = index * ROW_HEIGHT;
    el.scrollTop = Math.max(top + ROW_HEIGHT - el.clientHeight, Math.min(el.scrollTop, top));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    // The row menu is a child in React's tree: its keys are its own.
    if (e.target !== e.currentTarget) return;
    const row = rows[at];
    const isDir = row?.type === 'dir';
    const run = {
      ArrowDown: () => moveTo(Math.min(at + 1, rows.length - 1)),
      ArrowUp: () => moveTo(Math.max(at - 1, 0)),
      Home: () => moveTo(0),
      End: () => moveTo(rows.length - 1),
      ArrowRight: () => {
        if (isDir && !row.open) toggleFolder(hostId, row.path, expanded);
        else if (isDir && (rows[at + 1]?.depth ?? 0) > row.depth) moveTo(at + 1);
      },
      ArrowLeft: () => {
        if (isDir && row.open) toggleFolder(hostId, row.path, expanded);
        else if (row)
          moveTo(
            rows
              .slice(0, at)
              .map((r) => r.depth)
              .lastIndexOf(row.depth - 1),
          );
      },
      Enter: () => row && click(row, e),
      ContextMenu: () => row && openMenu(row, at),
      F10: () => e.shiftKey && row && openMenu(row, at),
    }[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };

  const openMenu = (row: TreeRow, index: number): void => {
    const el = document.getElementById(rowId(index));
    if (!el) return;
    setMenuRow(row);
    menu.openAbove(el);
  };

  const click = (row: TreeRow, e: Pick<MouseEvent, 'metaKey' | 'ctrlKey'>): void => {
    setCursor(row.path);
    if (row.type === 'dir') toggleFolder(hostId, row.path, expanded);
    else if (row.type === 'file')
      openFile(hostId, row.path, { intent: e.metaKey || e.ctrlKey ? 'add' : 'open' });
  };

  return (
    <div
      className="fx-rows"
      ref={scroller}
      data-testid="file-tree"
      role="tree"
      aria-label="Files"
      tabIndex={0}
      aria-activedescendant={at >= first && at < last ? rowId(at) : undefined}
      onFocus={(e) => {
        if (e.target !== e.currentTarget || at >= 0) return;
        const open = rows.findIndex((r) => r.path === current);
        setCursor(rows[Math.max(open, 0)]?.path ?? null);
      }}
      onKeyDown={onKeyDown}
    >
      {listed !== 'shown' && rows.length === 0 ? (
        <div className="fx-unlisted" data-testid="file-tree-unlisted">
          <LoadState
            view={listed}
            failed={{ text: listing?.error ?? '' }}
            away={away}
            onRetry={retry}
          />
        </div>
      ) : null}
      <div role="presentation" style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
        {rows.slice(first, last).map((row, i) => (
          <div
            key={row.path}
            id={rowId(first + i)}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-selected={row.path === current}
            aria-expanded={row.type === 'dir' ? row.open : undefined}
            className={`fx-row${row.path === current ? ' on' : ''}${row.path === cursor ? ' at' : ''}`}
            style={{
              position: 'absolute',
              top: (first + i) * ROW_HEIGHT,
              left: 0,
              right: 0,
              paddingLeft: 8 + row.depth * 14,
            }}
            data-testid="file-row"
            data-path={row.path}
            onClick={(e) => click(row, e)}
            onContextMenu={(e) => {
              setMenuRow(row);
              menu.openAt(e);
            }}
          >
            {row.type === 'dir' ? (
              <>
                {row.open ? (
                  <ChevronDown size={12} aria-hidden />
                ) : (
                  <ChevronRight size={12} aria-hidden />
                )}
                <Folder size={14} aria-hidden />
              </>
            ) : (
              <>
                <span className="sp12" />
                <File size={14} aria-hidden />
              </>
            )}
            <span className="nm">{row.name}</span>
            {editing.has(row.path) ? <span className="fx-live" data-testid="file-live" /> : null}
            {changed.has(row.path) ? (
              <span className="fx-mark mod" data-testid="file-changed" />
            ) : null}
          </div>
        ))}
      </div>
      <ContextMenu
        anchor={menu.anchor}
        items={
          menuRow
            ? rowMenu(
                hostId,
                menuRow,
                (menuRow.type === 'dir' ? folders : files).includes(menuRow.path),
              )
            : []
        }
        onClose={menu.close}
        label="File actions"
        testId="file-row-menu"
      />
    </div>
  );
}
