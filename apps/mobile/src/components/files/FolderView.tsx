// One folder's body (spec/15 § Files): the path with every segment tappable, then its entries, folders first.
// The screen around it supplies the header and decides what opening an entry does.

import { useDirStore, useHostAway, useRetryView, usePlacesStore } from '@patch/client';
import React from 'react';
import { Text } from 'react-native';
import { FolderList } from './FolderList';
import { PathCrumbs } from './PathCrumbs';
import { NotLoaded } from '../NotLoaded';
import { space, typography, useTheme } from '../../lib/theme';
import { useFolderView } from '../../lib/useFolderView';

export function FolderView({
  hostId,
  path,
  top,
  onTop,
  onFolder,
  onFile,
}: {
  hostId: string;
  path: string;
  /** Where the list opens: how far it was scrolled. */
  top?: number;
  onTop?(top: number): void;
  onFolder(path: string): void;
  onFile(path: string): void;
}): React.ReactElement {
  const colors = useTheme();
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? null);
  const { listing, changed, live } = useFolderView(hostId, path);
  React.useEffect(() => void usePlacesStore.getState().load(hostId), [hostId]);
  const { view, retry } = useRetryView(
    {
      hasValue: listing?.loaded === true,
      pending: !listing || listing.loading,
      error: listing?.error ?? null,
    },
    () => useDirStore.getState().list(hostId, path),
  );
  const away = useHostAway(hostId);
  return (
    <>
      {path === '/' ? null : <PathCrumbs path={path} home={home} onOpen={onFolder} />}
      {listing === undefined || view !== 'shown' ? (
        <NotLoaded
          view={view}
          error={view === 'failed' ? (listing?.error ?? null) : null}
          away={away}
          onRetry={retry}
        />
      ) : (
        <>
          {listing.entries.length === 0 ? (
            <Text style={{ ...typography.body, color: colors.ink3, padding: space.lg }}>
              Empty folder
            </Text>
          ) : null}
          <FolderList
            dir={path}
            entries={listing.entries}
            changed={changed}
            live={live}
            {...(top !== undefined && { top })}
            {...(onTop && { onTop })}
            onOpen={(to, entry) => (entry.type === 'dir' ? onFolder(to) : onFile(to))}
          />
        </>
      )}
    </>
  );
}
