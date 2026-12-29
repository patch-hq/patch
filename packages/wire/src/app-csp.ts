// The policy the app's own pages and workers run under: served by the server on
// `/app/*`, and by the desktop app on the screens it carries (spec/05 § Desktop
// web bundle). One definition, so both run the same policy and the e2e suite can
// put the page under the one production serves.

import { CONTENT_CSP } from './content-sandbox.js';

/**
 * The app's policy. In a browser the page and its server are one origin, and
 * `'self'` is both. The desktop app's page is the app's own (`patch://app`), so
 * it names the `server` origin it talks to for what comes from there: requests
 * and sockets, pictures, media and framed content.
 */
export function appCsp(server?: string): Record<string, string[]> {
  const from = server === undefined ? [] : [server];
  const sockets = server === undefined ? [] : [server.replace(/^http/, 'ws')];
  return {
    'default-src': ["'self'"],
    // `'wasm-unsafe-eval'` lets the page compile WebAssembly and nothing else:
    // Smart Turn runs as onnxruntime-web's WebAssembly (spec/07 § Direct calls).
    'script-src': ["'self'", "'wasm-unsafe-eval'"],
    'script-src-attr': ["'none'"],
    'style-src': ["'self'", "'unsafe-inline'"],
    'font-src': ["'self'", 'data:'],
    // A call the page runs with OpenAI itself posts its WebRTC offer to OpenAI
    // (spec/07 § Direct provider sessions). The page never sees an account key.
    'connect-src': ["'self'", ...from, ...sockets, 'wss:', 'https://api.openai.com'],
    // Composer attachment previews are shown from URL.createObjectURL(blob)
    // before upload.
    'img-src': ["'self'", ...from, 'data:', 'blob:'],
    // Read aloud plays the clips it fetched from URL.createObjectURL(blob).
    'media-src': ["'self'", ...from, 'blob:'],
    'frame-src': ["'self'", ...from],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'self'"],
    // No `upgrade-insecure-requests`: a server can be reached over plain HTTP on a
    // private network, where upgrading every asset to https fails them all and the
    // app shows nothing.
  };
}

/** The policy the server sends with the app. */
export const APP_CSP = appCsp();

export function cspHeader(directives: Record<string, string[]>): string {
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values].join(' '))
    .join(';');
}

/**
 * The policy of the frame an agent's page on a screen is written into
 * (web/public/page-frame.html). It lets the page run its own scripts, show images and
 * fetch data from anywhere on https, and always in an opaque origin, however it is
 * opened: whatever is written into it can reach neither the display's token nor the app.
 */
export const PAGE_FRAME_CSP = [
  CONTENT_CSP,
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'font-src * data:',
  "connect-src 'self' ws: wss: https:",
  "frame-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-ancestors 'self'",
].join('; ');
