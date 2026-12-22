// What a folder screen shows of a folder: its listing as last held (read again in place), the changed
// marks under it, and which files an agent is editing now (spec/14 § Files).

import { fileKey, useChangesStore, useDirStore, type Listing, type Marks } from '@patch/client';
import React from 'react';

const NONE: ReadonlySet<string> = new Set();

export function useFolderView(
  hostId: string,
  path: string,
): { listing: Listing | undefined; changed: ReadonlySet<string>; live: ReadonlySet<string> } {
  React.useEffect(() => {
    void useDirStore.getState().list(hostId, path);
    void useDirStore.getState().loadMarks(hostId, path);
  }, [hostId, path]);
  const key = fileKey(hostId, path);
  const listing = useDirStore((s) => s.lists[key]);
  const marks: Marks | undefined = useDirStore((s) => s.marks[key]);
  const changes = useChangesStore((s) => s.byHost[hostId]);
  const live = React.useMemo(
    () => new Set((changes ?? []).filter((c) => c.state === 'editing').map((c) => c.path)),
    [changes],
  );
  return { listing, changed: marks?.changed ?? NONE, live };
}
