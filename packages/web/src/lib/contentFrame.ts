// The sandbox of every frame that shows agent- or host-authored content
// (spec/14 § Viewing files). Such a frame never shares the app's origin, where
// the credential and the device key are stored.

import { CONTENT_SANDBOX } from '@patch/wire';
import { getDesktopBridge } from './desktopBridge.js';

/** What a frame's content does without: a script of its own, or links that open a page. */
export interface Narrowed {
  scripts?: boolean | undefined;
  popups?: boolean | undefined;
}

/**
 * The frame's `sandbox` value. Electron, unlike a browser, opens a window for a script that nobody clicked
 * for, so in the desktop app a page with scripts opens none: it asks for its links (`useLinkClick`).
 */
export function contentSandbox({ scripts = true, popups = true }: Narrowed): string {
  const opens = popups && !(scripts && getDesktopBridge());
  return CONTENT_SANDBOX.split(' ')
    .filter((token) => (token === 'allow-scripts' ? scripts : opens))
    .join(' ');
}

/** A sandboxed frame, for a page that is not React. */
export function createContentFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', contentSandbox({}));
  return frame;
}
