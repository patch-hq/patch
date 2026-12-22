import { api, useFilesStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { parentOf } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { openFile } from '../openFile.js';

const ui = () => useUiStore.getState();
const join = (folder: string, name: string): string => `${folder === '/' ? '' : folder}/${name}`;

async function attempt(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    ui().pushError(errorCopy.title('editorFailed'), { detail: err as Error });
  }
}

/** Ask for a name and make a file in `folder`; the new file opens. */
export async function newFile(hostId: string, folder: string): Promise<void> {
  const name = await ui().prompt({
    title: 'New file',
    placeholder: 'name',
    confirmLabel: 'Create',
  });
  if (!name) return;
  await attempt(async () => {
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
  if (name) await attempt(() => api.hostFileMkdir(hostId, join(folder, name)));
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
    await attempt(async () => {
      await api.hostFileRename(hostId, path, to);
      await useFilesStore.getState().rename(hostId, path, to);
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
    await attempt(async () => {
      await api.hostFileDelete(hostId, path);
      useFilesStore.getState().forget(hostId, path);
    });
  }
}
