// What the operating system knows Patch's own desktop app by, in every build of it. Whatever has to tell the
// app from any other reads it here.

/** The bundle id of the released Mac app (packages/desktop/electron-builder.yml `appId`). */
export const PATCH_APP_ID = 'dev.patchhq.app';

/** The released Mac app, and the Electron a development build runs in. */
export const PATCH_BUNDLE_IDS: readonly string[] = [PATCH_APP_ID, 'com.github.Electron'];

/**
 * The shortcuts the app takes whatever app is in front, as Electron writes them: a voice note to the Manager,
 * and a call with it. Pressing one is input to the app.
 */
export const patchHotkeys = (env: Record<string, string | undefined>): string[] => [
  env['PATCH_GLOBAL_HOTKEY'] ?? 'Control+Space',
  env['PATCH_GLOBAL_CALL_HOTKEY'] ?? 'Control+Shift+Space',
];

/** How the path of the app's program ends on Linux: the released AppImage's, and a development build's. */
const LINUX_PROGRAMS: readonly string[] = ['/patch', '/node_modules/electron/dist/electron'];

/** Whether `program`, the full path of what a Linux process runs, is the Patch app. */
export const isPatchProgram = (program: string): boolean =>
  LINUX_PROGRAMS.some((end) => program.endsWith(end));
