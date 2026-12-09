// The app's Content-Security-Policy, served on `/app/*` and on the workers the
// app starts (a dedicated worker runs under the policy of its own script's
// response). One definition, so the e2e suite can put the page under the policy
// production serves.

export const APP_CSP: Record<string, string[]> = {
  'default-src': ["'self'"],
  // `'wasm-unsafe-eval'` lets the page compile WebAssembly and nothing else:
  // Smart Turn runs as onnxruntime-web's WebAssembly (spec/07 § Direct calls).
  'script-src': ["'self'", "'wasm-unsafe-eval'"],
  'script-src-attr': ["'none'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'font-src': ["'self'", 'data:'],
  // A call the page runs with OpenAI itself posts its WebRTC offer to OpenAI
  // (spec/07 § Direct provider sessions). The page never sees an account key.
  'connect-src': ["'self'", 'wss:', 'https://api.openai.com'],
  // Composer attachment previews are shown from URL.createObjectURL(blob)
  // before upload.
  'img-src': ["'self'", 'data:', 'blob:'],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'self'"],
  // No `upgrade-insecure-requests`: a server can be reached over plain HTTP on a
  // private network, where upgrading every asset to https fails them all and the
  // app shows nothing.
};

export function cspHeader(directives: Record<string, string[]>): string {
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values].join(' '))
    .join(';');
}
