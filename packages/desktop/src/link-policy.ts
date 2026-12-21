// Link policy for the main window — spec/14 § "Links and web tabs".
//
// The renderer owns the click (packages/web/src/lib/linkClick.ts): a plain click on an
// external link opens a web tab there. This is the shell's safety net behind it.
//
//   will-navigate (this window about to navigate itself):
//     - same-origin  → an ordinary in-app SPA navigation, left alone
//     - anything else → blocked: the SPA must never navigate away
//
//   setWindowOpenHandler (window.open, target=_blank, and a ⌘/Ctrl/Shift-click,
//   which Chromium turns into a new-window request rather than a navigation):
//     - any http(s)  → the USER's real browser (shell.openExternal)
//     - anything else → blocked
//
// Kept electron-free so it is unit-testable under plain node.

import { originOf } from './web-bundle/app-scheme';

export type LinkAction =
  /** Same-origin: let the SPA route it. */
  | { kind: 'spa' }
  /** http(s) the user asked for OUTSIDE this window: hand to the OS browser. */
  | { kind: 'external'; url: string }
  /** Anything else (file:, javascript:, unparseable): refuse. */
  | { kind: 'block' };

/**
 * Decide whether the Patch window may navigate itself to `url`, where `appOrigin` is the
 * origin the SPA is served from. Only the SPA's own origin may; the renderer has already
 * routed every external link, so anything else reaching here is refused.
 *
 * NO FALLBACK: a refused URL is dropped, never quietly handed to the real browser.
 */
export function routeLink(url: string, appOrigin: string): LinkAction {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { kind: 'block' };
  }
  return originOf(target.href) === originOf(appOrigin) ? { kind: 'spa' } : { kind: 'block' };
}

/**
 * Policy for a NEW-WINDOW request (`window.open`, `<a target="_blank">`, or a
 * ⌘/Ctrl/Shift-click, which Chromium routes here rather than through
 * will-navigate). The difference from {@link routeLink}: the user has asked for
 * this page OUTSIDE the window they are in, so it goes to their REAL browser
 * rather than a web tab — including a same-origin `target="_blank"` (a
 * served attachment, a file link). Patch never spawns a second Electron window
 * for a link.
 *
 * Also the guard for a page Patch itself asks to show in the panel
 * (`patch:panel:open`) and for the right-click "Open Link in Patch" action: both
 * want the same "is this a real web page at all" test, with no same-origin
 * special case.
 */
export function routeWindowOpen(url: string): LinkAction {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { kind: 'block' };
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return { kind: 'block' };
  return { kind: 'external', url };
}
