import { fileKey, useDirStore, useFavourites } from '@patch/client';
import { ChevronDown, ChevronRight, File, Folder } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from 'react';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../../components/ContextMenu.js';
import { focusedRef } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { openFile } from '../openFile.js';
import { favouriteItem } from './favouriteItem.js';
import { useEditingPaths } from './useExplorer.js';
import { newFile, newFolder, remove, rename } from './rowActions.js';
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
    item('new-file', 'New file', () => void newFile(hostId, folder)),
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
  const unlisted = useDirStore((s) => s.lists[fileKey(hostId, root)]?.error ?? null);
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

  const click = (row: TreeRow, e: MouseEvent): void => {
    if (row.type === 'dir') toggleFolder(hostId, row.path, expanded);
    else if (row.type === 'file')
      openFile(hostId, row.path, { intent: e.metaKey || e.ctrlKey ? 'add' : 'open' });
  };

  return (
    <div className="fx-rows" ref={scroller} data-testid="file-tree">
      {unlisted !== null && rows.length === 0 ? (
        <div className="fx-unlisted" role="status" data-testid="file-tree-unlisted">
          {unlisted}
        </div>
      ) : null}
      <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
        {rows.slice(first, last).map((row, i) => (
          <div
            key={row.path}
            className={`fx-row${row.path === current ? ' on' : ''}`}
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
