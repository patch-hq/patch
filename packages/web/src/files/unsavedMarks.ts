import { fileKey, useFilesStore } from '@patch/client';
import { tabsOf } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';

/** Keep every file tab's unsaved mark on what its file says, whether or not its editor is mounted; returns the way to stop. */
export function markUnsavedFiles(): () => void {
  const sync = (): void => {
    const { files } = useFilesStore.getState();
    const layout = useLayoutStore.getState();
    for (const { id, ref, dirty } of tabsOf(layout)) {
      if (ref.kind !== 'file') continue;
      const file = files[fileKey(ref.hostId, ref.path)];
      const unsaved = file !== undefined && (file.saveError !== null || file.conflict !== null);
      if ((dirty ?? false) !== unsaved) layout.setDirty(id, unsaved);
    }
  };
  const stops = [useFilesStore.subscribe(sync), useLayoutStore.subscribe(sync)];
  sync();
  return () => stops.forEach((stop) => stop());
}
