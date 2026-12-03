// macOS Secure Keyboard Entry follows a focused password field: while one holds
// focus in a window the app owns, other apps can't see keystrokes (paste
// tools, keypad shortcuts). A field that keeps focus after the user has moved
// on, in a hidden agent tab or a page behind a sleeping display, leaves it on
// until Patch quits. These helpers drop that focus.

import type { WebContents } from 'electron';

/** Blur the focused element when it is a password field; true when it was. */
export const BLUR_PASSWORD_FOCUS_SCRIPT = `(() => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement && el.type === 'password') { el.blur(); return true; }
  return false;
})()`;

/** Drop password-field focus in every frame of a page. Failures are logged, not swallowed. */
export async function blurPasswordFocus(wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return;
  const frames = wc.mainFrame.framesInSubtree;
  await Promise.all(
    frames.map((frame) =>
      frame.executeJavaScript(BLUR_PASSWORD_FOCUS_SCRIPT).catch((err: unknown) => {
        console.error('secure input guard: could not check a frame for password focus', err);
      }),
    ),
  );
}
