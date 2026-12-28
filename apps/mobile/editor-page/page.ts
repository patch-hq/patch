// The editor WebView's page: one CodeMirror (`@patch/editor`) per opened file, driven by messages from the app.
//
// The page decides nothing about files. It reports that the text changed (`dirty`), the cursor, and the
// number of changes shown; the app asks for the text when it needs it (`text`) and the page also offers it
// after each typing pause, so the app's synchronous reader has it before an autosave. Message shapes are in
// `src/lib/editorPage.ts`.

import { createEditor, type Editor } from '@patch/editor';

/** How long typing pauses before the page sends the text on its own. */
const SETTLE_MS = 400;
/** How long scrolling rests before the page says where it is. */
const SCROLL_SETTLE_MS = 100;

declare global {
  interface Window {
    ReactNativeWebView: { postMessage(message: string): void };
    __patch: { receive(message: Command): void };
  }
}

type Command =
  | {
      type: 'open';
      path: string;
      doc: string;
      baseline: string | null;
      line?: number;
      top?: number;
      readOnly: boolean;
    }
  | { type: 'set'; doc: string }
  | { type: 'baseline'; text: string | null }
  | { type: 'text'; id: number }
  | { type: 'theme'; vars: Record<string, string> }
  | { type: 'goto'; line: number }
  | { type: 'find' }
  | { type: 'focus' };

const post = (message: object): void =>
  window.ReactNativeWebView.postMessage(JSON.stringify(message));

let editor: Editor | null = null;
let settle: ReturnType<typeof setTimeout> | undefined;
let scrolled: ReturnType<typeof setTimeout> | undefined;

const sendText = (id: number): void => post({ type: 'text', id, text: editor?.getText() ?? '' });

/** Text typed and not yet sent goes now: a hidden page may be stopped before the pause is over. */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || settle === undefined) return;
  clearTimeout(settle);
  settle = undefined;
  sendText(0);
});

function open(c: Extract<Command, { type: 'open' }>): void {
  editor?.destroy();
  clearTimeout(settle);
  clearTimeout(scrolled);
  const parent = document.getElementById('editor')!;
  parent.textContent = '';
  editor = createEditor(parent, {
    path: c.path,
    doc: c.doc,
    baseline: c.baseline,
    readOnly: c.readOnly,
    autocorrect: true,
    ...(c.line !== undefined && { line: c.line }),
    onChange() {
      post({ type: 'dirty' });
      clearTimeout(settle);
      settle = setTimeout(() => {
        settle = undefined;
        sendText(0);
      }, SETTLE_MS);
    },
    onCursor: (position) => post({ type: 'cursor', ...position }),
    onChunks: (count) => post({ type: 'chunks', count }),
  });
  const scroller = parent.querySelector('.cm-scroller')!;
  const { top } = c;
  // After CodeMirror has measured the text: before that the page is not tall enough to scroll.
  if (top !== undefined) requestAnimationFrame(() => (scroller.scrollTop = top));
  scroller.addEventListener('scroll', () => {
    clearTimeout(scrolled);
    scrolled = setTimeout(
      () => post({ type: 'scroll', top: scroller.scrollTop }),
      SCROLL_SETTLE_MS,
    );
  });
}

window.__patch = {
  receive(c) {
    if (c.type === 'open') return open(c);
    if (c.type === 'theme') {
      for (const [name, value] of Object.entries(c.vars)) {
        document.documentElement.style.setProperty(name, value);
      }
      return;
    }
    if (!editor) throw new Error(`editor page got ${c.type} before open`);
    if (c.type === 'set') editor.setDoc(c.doc);
    else if (c.type === 'baseline') editor.setBaseline(c.text);
    else if (c.type === 'text') sendText(c.id);
    else if (c.type === 'goto') editor.goToLine(c.line);
    else if (c.type === 'find') editor.openFind();
    else editor.focus();
  },
};

window.onerror = (message) => post({ type: 'error', message: String(message) });
// The keyboard resizing the view must not leave the line being typed on hidden behind it.
window.addEventListener('resize', () =>
  document.querySelector('.cm-cursor-primary, .cm-cursor')?.scrollIntoView({ block: 'nearest' }),
);
post({ type: 'ready' });
