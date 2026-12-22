// What a change's answer has to say once the server takes it: an archive says what it stopped.

import { archiveCancelledNote, type ArchiveCancelled } from '@patch/wire';
import { changeLanded } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';

export function watchChangeNotices(): () => void {
  return changeLanded.subscribe(({ name, body, answer }) => {
    if (name !== 'chat.archive' || !(body as { archived: boolean }).archived) return;
    const note = archiveCancelledNote(
      (answer as { cancelled?: ArchiveCancelled } | null)?.cancelled,
    );
    if (note) useUiStore.getState().pushOk('Archived', note);
  });
}
