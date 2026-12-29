/**
 * The app's shortcuts that work whatever app is in front: a voice note to the Manager and a call with it, as
 * Electron accelerators. They are @patch/wire's `patchHotkeys`, by which a host keeps an agent off them; the
 * shipped main process cannot load that, so they are written out here (hotkeys.test.ts holds the two together).
 */
export const globalHotkeys = (env: Record<string, string | undefined>) => ({
  note: env['PATCH_GLOBAL_HOTKEY'] ?? 'Control+Space',
  call: env['PATCH_GLOBAL_CALL_HOTKEY'] ?? 'Control+Shift+Space',
});
