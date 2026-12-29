// A Pad's editor opened as a top-level page has no surface around it, so Send
// stays off. This makes the page the editor's surface: it tells the editor it
// can send, and sends with `bearer`. The editor is the frame `#pad-editor` when
// the page has one, as a surface frames it, and otherwise the page itself
// (a top-level editor is its own parent).

import type { BrowserContext, Page } from 'playwright';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const window: any, document: any;

export async function actAsPadSurface(
  target: Page | BrowserContext,
  bearer: string,
): Promise<void> {
  await target.addInitScript((jwt: string) => {
    // Init scripts run in every frame: only the top page is the surface.
    if (window !== window.top) return;
    const editor = (): any => document.getElementById('pad-editor')?.contentWindow ?? window;
    window.addEventListener('message', (e: any) => {
      if (e.source !== editor() || !e.data) return;
      if (e.data.type === 'pad:state')
        editor().postMessage({ type: 'pad:host', send: true, message: true }, '*');
      if (e.data.type !== 'pad:send') return;
      const batch = e.data.batch;
      window
        .fetch(`/api/pads/${e.data.id}/send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
          body: JSON.stringify({ id: batch, message: e.data.message }),
        })
        .then(
          (r: any) =>
            r.ok
              ? { ok: true }
              : { ok: false, status: r.status, error: `the server answered ${r.status}` },
          (err: Error) => ({ ok: false, error: err.message }),
        )
        .then((result: object) =>
          editor().postMessage({ type: 'pad:sent', batch, ...result }, '*'),
        );
    });
  }, bearer);
}
