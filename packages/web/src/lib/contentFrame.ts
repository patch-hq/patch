// The sandbox of every frame that shows agent- or host-authored content
// (spec/14 § Viewing files). Such a frame never shares the app's origin, where
// the credential and the device key are stored.

import { CONTENT_SANDBOX } from '@patch/wire';

/** The frame's `sandbox` value. A document that needs no script of its own runs none. */
export function contentSandbox(scripts: boolean): string {
  if (scripts) return CONTENT_SANDBOX;
  return CONTENT_SANDBOX.split(' ')
    .filter((token) => token !== 'allow-scripts')
    .join(' ');
}

/** A sandboxed frame, for a page that is not React. */
export function createContentFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', CONTENT_SANDBOX);
  return frame;
}
