import {
  api,
  isUnder,
  moveFavourites,
  parentOf,
  setFavourite,
  useFilesStore,
  type FavouriteKind,
} from '@patch/client';
import { errorCopy, type ErrorTitle } from '@patch/wire';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { openFile } from '../openFile.js';

const ui = () => useUiStore.getState();
const join = (folder: string, name: string): string => `${folder === '/' ? '' : folder}/${name}`;

async function attempt(title: ErrorTitle, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    ui().pushError(title, { detail: err as Error });
  }
}

export const markFavourite = (
  hostId: string,
  path: string,
  kind: FavouriteKind,
  on: boolean,
): Promise<void> =>
  attempt(errorCopy.title('favouritesNotSaved'), () => setFavourite(hostId, path, kind, on));

const favouritesFollow = (hostId: string, from: string, to: string | null): Promise<void> =>
  attempt(errorCopy.title('favouritesNotSaved'), () => moveFavourites(hostId, from, to));

/** Ask for a name and make a file in `folder`; the new file opens. */
export async function newFile(hostId: string, folder: string): Promise<void> {
  const name = await ui().prompt({
    title: 'New file',
    placeholder: 'name',
    confirmLabel: 'Create',
  });
  if (!name) return;
  await attempt(errorCopy.failed('create'), async () => {
    const { path } = await api.hostFileCreate(hostId, join(folder, name));
    openFile(hostId, path);
  });
}

export async function newFolder(hostId: string, folder: string): Promise<void> {
  const name = await ui().prompt({
    title: 'New folder',
    placeholder: 'name',
    confirmLabel: 'Create',
  });
  if (name)
    await attempt(errorCopy.failed('create'), () => api.hostFileMkdir(hostId, join(folder, name)));
}

export async function rename(hostId: string, path: string): Promise<void> {
  const current = path.slice(path.lastIndexOf('/') + 1);
  const name = await ui().prompt({
    title: 'Rename',
    initialValue: current,
    confirmLabel: 'Rename',
  });
  if (name && name !== current) {
    const to = join(parentOf(path), name);
    await attempt(errorCopy.failed('rename'), async () => {
      await useFilesStore.getState().settle(hostId, path);
      await api.hostFileRename(hostId, path, to);
      // The text moves first, then the tabs in the same step: an editor never sees one without the other.
      const saved = useFilesStore.getState().rename(hostId, path, to);
      await Promise.all([saved, useLayoutStore.getState().moveFiles(hostId, path, to)]);
      await favouritesFollow(hostId, path, to);
    });
  }
}

export async function remove(hostId: string, path: string): Promise<void> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const ok = await ui().confirm({
    title: 'Delete',
    message: `Delete ${name}?`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (ok) {
    await attempt(errorCopy.failed('delete'), async () => {
      await api.hostFileDelete(hostId, path);
      useFilesStore.getState().forget(hostId, path);
      await useLayoutStore
        .getState()
        .closeWhere(
          (ref) => ref.kind === 'file' && ref.hostId === hostId && isUnder(ref.path, path),
        );
      await favouritesFollow(hostId, path, null);
    });
  }
}
