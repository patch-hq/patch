import type { FavouriteKind } from '@patch/client';
import type { ContextMenuItem } from '../../components/ContextMenu.js';
import { markFavourite } from './rowActions.js';

/** The menu row that adds or removes a favourite. */
export const favouriteItem = (
  hostId: string,
  path: string,
  kind: FavouriteKind,
  on: boolean,
): ContextMenuItem => ({
  id: 'favourite',
  label: on ? 'Remove from favourites' : 'Add to favourites',
  icon: null,
  run: () => void markFavourite(hostId, path, kind, !on),
});
