// "Kokoro on this computer": the desktop app's own copy of the speech model for
// direct calls, downloaded in the background. The work shows in the bell
// (lib/appTasks.ts); Settings → Voice calls reads the same task.

import { getDesktopBridge } from './desktopBridge.js';
import { startAppTask } from './appTasks.js';
import { bytesFigure } from './componentTasks.js';

export const LOCAL_TTS_TASK = 'tts-local';

/** Download the model unless it is already here. A failure shows in the bell. */
export async function downloadLocalTtsModel(): Promise<void> {
  const tts = getDesktopBridge()?.localTts;
  if (!tts) throw new Error('Kokoro on this computer only runs in the desktop app');
  const status = await tts.status();
  if (status.installed) return;
  const task = startAppTask({
    id: LOCAL_TTS_TASK,
    label: 'Kokoro on this computer',
    href: '/settings/voice',
    doneMessage: 'Direct call speech is ready',
  });
  try {
    await tts.download((p) =>
      task.update(p.total > 0 ? p.received / p.total : null, bytesFigure(p.received, p.total)),
    );
    task.done();
  } catch (e) {
    task.fail((e as Error).message);
  }
}
