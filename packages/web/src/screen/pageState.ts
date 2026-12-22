// What a page on a screen remembers (spec/16 § The page box). The page runs in
// a sandboxed frame with an origin of its own, so it is handed its last state
// when it is drawn and posts each new one out; the display keeps it and passes
// it to the server, which is where an agent reads it.

import { SCREEN_STATE_MAX_CHARS } from '@patch/wire/device-control';

const MESSAGE = 'patch.screen.save';

/** JSON that is safe inside a `<script>`. */
const inScript = (json: string): string => json.replace(/</g, '\\u003c');

/** The page with `window.patch` in it, ahead of the page's own scripts but after its doctype. */
export function pageDocument(html: string, state: string | null): string {
  const script =
    `<script>window.patch={state:${inScript(state ?? 'null')},save(s){this.state=s;` +
    `parent.postMessage({type:'${MESSAGE}',state:JSON.stringify(s)},'*')}}</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return doctype + script + html.slice(doctype.length);
}

/** The state a frame posted, null when the message is not one. Throws when it is too big to keep. */
export function savedState(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, state } = data as { type?: unknown; state?: unknown };
  if (type !== MESSAGE || typeof state !== 'string') return null;
  if (state.length > SCREEN_STATE_MAX_CHARS) {
    throw new Error(`This page saved more than ${SCREEN_STATE_MAX_CHARS} characters.`);
  }
  return state;
}
