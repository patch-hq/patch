import { EditorView, basicSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { unifiedMergeView } from '@codemirror/merge';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

// Patch palette: reads the app's CSS variables so light/dark follows the app.
const style = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.45em', fontWeight: '650', color: 'var(--cm-ink)' },
  { tag: t.heading2, fontSize: '1.25em', fontWeight: '650', color: 'var(--cm-ink)' },
  { tag: t.heading3, fontSize: '1.1em', fontWeight: '650', color: 'var(--cm-ink)' },
  { tag: t.strong, fontWeight: '650' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--cm-faint)' },
  { tag: t.monospace, fontFamily: 'var(--cm-mono)', color: 'var(--cm-code)' },
  { tag: t.link, color: 'var(--cm-accent)', textDecoration: 'underline' },
  { tag: t.url, color: 'var(--cm-faint)' },
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.modifier], color: 'var(--cm-kw)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--cm-str)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--cm-num)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--cm-faint)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--cm-fn)' },
  { tag: [t.typeName, t.className], color: 'var(--cm-type)' },
  { tag: t.propertyName, color: 'var(--cm-prop)' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', background: 'var(--cm-bg)', color: 'var(--cm-ink)', fontSize: 'var(--cm-size, 14px)' },
  '.cm-scroller': { fontFamily: 'var(--cm-font)', lineHeight: '1.65' },
  '.cm-content': { padding: '14px 0', maxWidth: 'var(--cm-measure, none)' },
  '.cm-gutters': { background: 'var(--cm-bg)', border: '0', color: 'var(--cm-faint)' },
  '.cm-activeLine, .cm-activeLineGutter': { background: 'var(--cm-active)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--cm-accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { background: 'var(--cm-sel) !important' },
  '.cm-changedLine': { background: 'var(--cm-add) !important' },
  '.cm-deletedChunk': { background: 'var(--cm-del)', paddingLeft: '6px' },
  '.cm-deletedChunk del': { textDecoration: 'none', opacity: '.7' },
  '.cm-changedText, .cm-insertedLine .cm-changedText': { background: 'transparent' },
  '.cm-changeGutter': { width: '3px', paddingLeft: '2px' },
  '.cm-changedLineGutter': { background: 'var(--cm-accent)' },
  '.cm-deletedLineGutter': { background: 'var(--cm-red)' },
  '.cm-chunkButtons': { position: 'absolute', right: '12px', marginTop: '2px' },
  '.cm-chunkButtons .fx-undo': { font: 'inherit', fontSize: '12px', fontFamily: 'var(--cm-ui)', padding: '2px 8px', borderRadius: '6px',
    border: '1px solid var(--cm-line)', background: 'var(--cm-bg)', color: 'var(--cm-ink)', cursor: 'pointer', margin: '2px 4px 2px 0' },
  '.cm-panels': { background: 'var(--cm-panel)', color: 'var(--cm-ink)', fontFamily: 'var(--cm-ui)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--cm-line)' },
  '.cm-search input, .cm-search button': { fontFamily: 'var(--cm-ui)', fontSize: '13px' },
  '.cm-foldGutter span': { color: 'var(--cm-faint)' },
});

const langs = { md: () => yamlFrontmatter({ content: markdown() }), ts: () => javascript({ typescript: true }), json: () => json() };

window.mountCM = (el, { lang, doc, original, lineNumbers = true, prose = false, wrap = false, status, saved, scrollTo }) => {
  const ext = [basicSetup, keymap.of([indentWithTab]), langs[lang](), syntaxHighlighting(style), theme];
  if (prose || wrap) ext.push(EditorView.lineWrapping);
  if (status) {
    const pos = document.getElementById(status + '-pos'), save = document.getElementById(status + '-save');
    let timer;
    ext.push(EditorView.updateListener.of((u) => {
      const head = u.state.selection.main.head, line = u.state.doc.lineAt(head);
      if (pos) pos.textContent = `Ln ${line.number}, Col ${head - line.from + 1}`;
      if (u.docChanged && save) { save.textContent = 'Saving…'; clearTimeout(timer); timer = setTimeout(() => { save.textContent = 'Saved'; }, 700); }
    }));
  }
  if (!lineNumbers) ext.push(EditorView.theme({ '.cm-lineNumbers': { display: 'none' }, '.cm-foldGutter': { display: 'none' } }));
  if (original !== undefined) ext.push(unifiedMergeView({ original, gutter: true, highlightChanges: false, mergeControls: (type, action) => { const b = document.createElement(type === 'reject' ? 'button' : 'span'); if (type === 'reject') { b.textContent = 'Undo change'; b.className = 'fx-undo'; b.onmousedown = action; } return b; }, syntaxHighlightDeletions: true }));
  const view = new EditorView({ state: EditorState.create({ doc, extensions: ext }), parent: el });
  if (scrollTo) view.dispatch({ selection: { anchor: view.state.doc.line(scrollTo).from }, scrollIntoView: true });
  return view;
};
