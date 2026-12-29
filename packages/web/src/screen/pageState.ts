// What a page on a screen remembers (spec/16 § The page box). Whatever the user
// ticks, picks or types on a page is kept without the page doing anything: the
// display puts a small script ahead of it that posts each change out, and gives
// the kept answers back whenever the page is drawn again. The page runs in a
// sandboxed frame with an origin of its own, so the display holds them and
// passes them to the server, which is where an agent reads them.

import { SCREEN_STATE_MAX_CHARS } from '@patch/wire/device-control';
import { PAGE_COLOR } from '@patch/wire/screen-call';

const MESSAGE = 'patch.screen.save';
/** public/page-frame.html says it is ready for a page. */
const READY = 'patch.screen.frame-ready';

type Answers = Record<string, boolean | string>;
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * Keeps what the user sets on this page's controls, by each control's label, so an answer
 * finds its line again when an update moves it. Runs inside the page's frame, sent there as
 * source text: it can use nothing from this module.
 */
export function keepAnswers(answers: Answers, post: (answers: Answers) => void): void {
  const skip = ['button', 'submit', 'reset', 'image', 'file', 'hidden', 'password'];
  const ticks = (c: Control): c is HTMLInputElement => c.type === 'checkbox' || c.type === 'radio';
  /** Every control by name; a repeated label is numbered in page order. */
  const controls = (): Map<string, Control> => {
    const named = new Map<string, Control>();
    document.querySelectorAll<Control>('input, select, textarea').forEach((c) => {
      if (skip.includes(c.type)) return;
      const label =
        c.labels?.[0]?.textContent ||
        c.getAttribute('aria-label') ||
        c.closest('li, tr')?.textContent ||
        c.name ||
        c.id;
      const base = label.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Unnamed';
      let name = base;
      for (let n = 2; named.has(name); n++) name = `${base} (${n})`;
      named.set(name, c);
    });
    return named;
  };

  // The frame's own `localStorage` throws, so a page that keeps things itself gets one held here,
  // each value beside the answers under its key.
  const PREFIX = 'saved: ';
  const keys = (): string[] =>
    Object.keys(answers)
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => k.slice(PREFIX.length));
  const put = (key: string, value: string | undefined): void => {
    if (value === undefined) delete answers[PREFIX + key];
    else answers[PREFIX + key] = value;
    post(answers);
  };
  const storage = {
    getItem: (k: string) => (answers[PREFIX + k] as string | undefined) ?? null,
    setItem: (k: string, v: unknown) => {
      if (answers[PREFIX + k] !== String(v)) put(k, String(v));
    },
    removeItem: (k: string) => put(k, undefined),
    clear: () => keys().forEach((k) => put(k, undefined)),
    key: (i: number) => keys()[i] ?? null,
    get length() {
      return keys().length;
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: new Proxy(storage, {
      get: (t, k) => (k in t ? Reflect.get(t, k) : answers[PREFIX + String(k)]),
      set: (_t, k, v) => (put(String(k), String(v)), true),
      deleteProperty: (_t, k) => (put(String(k), undefined), true),
    }),
  });

  const drawn = new WeakSet<Control>();
  /** Told to the page's own script once each, so a handler that re-draws the page cannot go round for ever. */
  const told = new Set<string>();
  let restoring = false;
  const restore = (): void => {
    restoring = true;
    controls().forEach((c, name) => {
      if (drawn.has(c)) return;
      drawn.add(c);
      const kept = answers[name];
      if (kept === undefined || kept === (ticks(c) ? c.checked : c.value)) return;
      if (ticks(c)) c.checked = kept === true;
      else c.value = String(kept);
      if (told.has(name)) return;
      told.add(name);
      c.dispatchEvent(new Event('change', { bubbles: true }));
    });
    restoring = false;
  };

  // Ahead of the page's own handlers, which may re-draw the control that was touched.
  const changed = (e: Event): void => {
    if (restoring) return;
    controls().forEach((c, name) => {
      const at = e.target as Control;
      if (c === at) answers[name] = ticks(c) ? c.checked : c.value;
      else if (at.type === 'radio' && c.type === 'radio' && c.name === at.name)
        delete answers[name];
      else return;
      drawn.add(c);
      told.add(name);
    });
    post(answers);
  };
  window.addEventListener('change', changed, true);
  window.addEventListener('input', changed, true);

  const start = (): void => {
    restore();
    new MutationObserver(restore).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}

export const isFrameReady = (data: unknown): boolean =>
  (data as { type?: unknown } | null)?.type === READY;

/** The page with the script that keeps its answers ahead of its own, but after its doctype. */
export function pageDocument(html: string, state: string | null): string {
  const answers = (state ?? '{}').replace(/</g, '\\u003c');
  const post = `(s)=>parent.postMessage({type:'${MESSAGE}',state:JSON.stringify(s)},'*')`;
  const script = `<script>(${keepAnswers.toString()})(${answers},${post})</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return doctype + script + html.slice(doctype.length);
}

/** The colour an artifact says it has at its foot (http/content-shim.ts), null when the message is not one. */
export function footColor(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, color } = data as { type?: unknown; color?: unknown };
  return type === 'patch-foot' && typeof color === 'string' && PAGE_COLOR.test(color)
    ? color
    : null;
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
