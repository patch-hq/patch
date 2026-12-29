import { indentWithTab } from '@codemirror/commands';
import { openSearchPanel } from '@codemirror/search';
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { changeView, chunkCount } from './changes.js';
import { languageOf } from './language.js';
import { theme } from './theme.js';

export interface EditorOptions {
  /** Absolute or relative path; picks the language and whether lines wrap. */
  path: string;
  doc: string;
  /** The text the change view compares against; null or absent shows a plain editor. */
  baseline?: string | null;
  readOnly?: boolean;
  /** For reading a change to its end: the lines with no change near them are folded away, and the rest wrap. */
  onlyChanges?: boolean;
  /** Let the on-screen keyboard correct words; CodeMirror turns it off otherwise. */
  autocorrect?: boolean;
  /** Put the cursor on this 1-based line and scroll it into view. */
  line?: number;
  /** The user (or an Undo) changed the text. Not called for `setDoc`. Read it with `getText`. */
  onChange?(editor: Editor): void;
  onCursor?(position: { line: number; col: number }): void;
  /** The number of changes left in the change view; called when it changes. */
  onChunks?(count: number): void;
}

export interface Editor {
  getText(): string;
  /** Replace the text from outside (a reload), touching only what differs so the cursor stays. */
  setDoc(text: string): void;
  /** Compare against `text`; null removes the change view. */
  setBaseline(text: string | null): void;
  goToLine(line: number): void;
  openFind(): void;
  focus(): void;
  destroy(): void;
}

const external = Annotation.define<boolean>();

/** The one range that differs between `a` and `b`, so a reload leaves the rest of the text alone. */
function differing(a: string, b: string): { from: number; to: number; insert: string } {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

export function createEditor(parent: HTMLElement, o: EditorOptions): Editor {
  const language = languageOf(o.path);
  const syntax = new Compartment();
  const changes = new Compartment();
  const readOnly = o.readOnly === true;
  const baselineExtension = (text: string | null | undefined): Extension =>
    text == null ? [] : changeView(text, readOnly, o.onlyChanges === true);
  let chunks = 0;
  const reportChunks = (state: EditorState): void => {
    const count = chunkCount(state);
    if (count === chunks) return;
    chunks = count;
    o.onChunks?.(count);
  };

  const extensions: Extension[] = [
    basicSetup,
    keymap.of([indentWithTab]),
    theme,
    syntax.of([]),
    changes.of(baselineExtension(o.baseline)),
    EditorView.updateListener.of((update) => {
      const fromOutside = update.transactions.some((tr) => tr.annotation(external));
      if (update.docChanged && !fromOutside) o.onChange?.(handle);
      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        o.onCursor?.({ line: line.number, col: head - line.from + 1 });
      }
      reportChunks(update.state);
    }),
  ];
  if (language.wrap || o.onlyChanges) extensions.push(EditorView.lineWrapping);
  if (o.autocorrect) extensions.push(EditorView.contentAttributes.of({ autocorrect: 'on' }));
  if (readOnly) extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false));

  const view = new EditorView({
    state: EditorState.create({ doc: o.doc, extensions }),
    parent,
  });

  const goToLine = (line: number): void => {
    const target = view.state.doc.line(Math.min(Math.max(line, 1), view.state.doc.lines));
    view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
  };
  if (o.line !== undefined) goToLine(o.line);
  reportChunks(view.state);

  let live = true;
  void language.load().then((support) => {
    if (live && support) view.dispatch({ effects: syntax.reconfigure(support) });
  });

  const handle: Editor = {
    getText: () => view.state.doc.toString(),
    setDoc(text) {
      const change = differing(view.state.doc.toString(), text);
      if (change.from === change.to && change.insert === '') return;
      view.dispatch({ changes: change, annotations: external.of(true) });
    },
    setBaseline(text) {
      view.dispatch({ effects: changes.reconfigure(baselineExtension(text)) });
    },
    goToLine,
    openFind: () => void openSearchPanel(view),
    focus: () => view.focus(),
    destroy() {
      live = false;
      view.destroy();
    },
  };
  return handle;
}
