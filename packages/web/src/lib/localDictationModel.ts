// "Parakeet on this computer": the desktop app's own copy of the speech models,
// downloaded in the background. The work shows in the bell (lib/appTasks.ts);
// Settings → Dictation reads the same task.

import { getDesktopBridge } from './desktopBridge.js';
import { startAppTask } from './appTasks.js';
import { bytesFigure } from './componentTasks.js';

export const LOCAL_DICTATION_TASK = 'dictation-local';

/** Download the models unless they are already here. A failure shows in the bell. */
export async function downloadLocalDictationModel(): Promise<void> {
  const stt = getDesktopBridge()?.localStt;
  if (!stt) throw new Error('Parakeet on this computer only runs in the desktop app');
  const status = await stt.status();
  if (status.installed) return;
  const task = startAppTask({
    id: LOCAL_DICTATION_TASK,
    label: 'Parakeet on this computer',
    href: '/settings/dictation',
    doneMessage: 'Dictation is ready',
  });
  try {
    await stt.download((p) =>
      task.update(p.total > 0 ? p.received / p.total : null, bytesFigure(p.received, p.total)),
    );
    task.done();
  } catch (e) {
    task.fail((e as Error).message);
  }
}
