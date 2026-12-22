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

/**
 * A frame for a web app at an address of its own. It keeps its origin, so it has its own storage
 * and sign-in; it can open no window and take the page around it nowhere. An address on this
 * page's origin would share the credential, so it is refused.
 */
export function createAppFrame(url: string): HTMLIFrameElement {
  if (new URL(url).origin === location.origin) {
    throw new Error('Patch itself cannot be opened inside a page.');
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
  frame.referrerPolicy = 'no-referrer';
  frame.src = url;
  return frame;
}

/** A sandboxed frame, for a page that is not React. */
export function createContentFrame(): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', CONTENT_SANDBOX);
  return frame;
}
