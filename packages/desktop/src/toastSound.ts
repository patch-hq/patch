// The sound a native toast is shown with, per notification rung and kind
// (spec/09 § Notification sounds). Every toast is shown silent and the shell
// plays Patch's own sound beside it, the same file the phone plays: a system
// sound differs from Mac to Mac, and the toast's own sound is dropped when
// Notification Centre mutes it. Electron-free so it is unit-testable.

import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type NotifyPriority = 'silent' | 'normal' | 'urgent';

/** One of the files in build/sounds, rendered by packages/web/scripts/render-call-sounds.mjs. */
export type ToastSoundName = 'normal' | 'urgent' | 'question' | 'timer';

/** The sound a toast of `priority` and `kind` plays; none for a silent one. */
export function toastSound(
  priority: NotifyPriority | undefined,
  kind?: string,
): ToastSoundName | undefined {
  if (priority === 'silent') return undefined;
  if (priority === 'urgent') return 'urgent';
  if (kind === 'ask') return 'question';
  return 'normal';
}

/** Where a sound's file is: in the app's resources when packaged, in build/sounds in development. */
export function soundFile(
  name: ToastSoundName,
  opts: { packaged: boolean; resourcesPath: string; devDir: string },
): string {
  const path = opts.packaged
    ? join(opts.resourcesPath, 'sounds', `${name}.wav`)
    : join(opts.devDir, '..', 'build', 'sounds', `${name}.wav`);
  if (!existsSync(path)) {
    throw new Error(
      `The ${name} notification sound is missing at ${path}. Run \`node packages/web/scripts/render-call-sounds.mjs\`.`,
    );
  }
  return path;
}

/** The command that plays a WAV file on this platform. Windows is not built yet. */
export function soundPlayer(
  platform: NodeJS.Platform,
  file: string,
): { cmd: string; args: string[] } {
  if (platform === 'darwin') return { cmd: 'afplay', args: [file] };
  if (platform === 'linux') return { cmd: 'paplay', args: [file] };
  throw new Error(`no notification sound player on ${platform}`);
}
