import { useFavourites, type FavouriteKind } from '@patch/client';
import { File, Folder } from 'lucide-react';
import { useState, type JSX } from 'react';
import { ContextMenu, useContextMenu } from '../../components/ContextMenu.js';
import { useFilesUiStore } from '../filesUiStore.js';
import { openFile } from '../openFile.js';
import { favouriteItem } from './favouriteItem.js';
import { FoldSection } from './FoldSection.js';

interface Favourite {
  path: string;
  kind: FavouriteKind;
}

/** The folders and files the user marked on this host. */
export function Favourites({ hostId }: { hostId: string }): JSX.Element | null {
  const folders = useFavourites(hostId, 'dir');
  const files = useFavourites(hostId, 'file');
  const menu = useContextMenu();
  const [picked, setPicked] = useState<Favourite | null>(null);
  const rows: Favourite[] = [
    ...folders.map((path) => ({ path, kind: 'dir' as const })),
    ...files.map((path) => ({ path, kind: 'file' as const })),
  ];
  if (rows.length === 0) return null;
  return (
    <FoldSection title="Favourites" section="favouritesOpen" testId="favourites">
      <div className="fx-favs">
        {rows.map((row) => {
          const Icon = row.kind === 'dir' ? Folder : File;
          return (
            <button
              key={`${row.kind}:${row.path}`}
              type="button"
              className="fx-fav"
              data-testid="favourite-row"
              title={row.path}
              onClick={(e) => {
                if (row.kind === 'dir') useFilesUiStore.getState().showFolder(hostId, row.path);
                else
                  openFile(hostId, row.path, { intent: e.metaKey || e.ctrlKey ? 'add' : 'open' });
              }}
              onContextMenu={(e) => {
                setPicked(row);
                menu.openAt(e);
              }}
            >
              <Icon size={14} aria-hidden />
              <span className="nm">{row.path.slice(row.path.lastIndexOf('/') + 1) || '/'}</span>
            </button>
          );
        })}
      </div>
      <ContextMenu
        anchor={menu.anchor}
        items={picked ? [favouriteItem(hostId, picked.path, picked.kind, true)] : []}
        onClose={menu.close}
        label="Favourite actions"
        testId="favourite-menu"
      />
    </FoldSection>
  );
}
