import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/**
 * The variables the theme reads. The host page defines them from its own palette, so light and
 * dark follow the page with no editor code involved.
 */
export const THEME_VARIABLES = [
  '--cm-bg',
  '--cm-ink',
  '--cm-faint',
  '--cm-accent',
  '--cm-line',
  '--cm-panel',
  '--cm-active',
  '--cm-sel',
  '--cm-add',
  '--cm-del',
  '--cm-red',
  '--cm-code',
  '--cm-kw',
  '--cm-str',
  '--cm-num',
  '--cm-fn',
  '--cm-type',
  '--cm-prop',
  '--cm-font',
  '--cm-mono',
  '--cm-ui',
  '--cm-size',
] as const;

const highlight = HighlightStyle.define([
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
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: 'var(--cm-faint)',
    fontStyle: 'italic',
  },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--cm-fn)' },
  { tag: [t.typeName, t.className], color: 'var(--cm-type)' },
  { tag: t.propertyName, color: 'var(--cm-prop)' },
]);

const base = EditorView.theme({
  '&': {
    height: '100%',
    background: 'var(--cm-bg)',
    color: 'var(--cm-ink)',
    fontSize: 'var(--cm-size, 14px)',
  },
  '.cm-scroller': { fontFamily: 'var(--cm-font)', lineHeight: '1.65' },
  '.cm-content': { padding: '14px 0' },
  '.cm-gutters': { background: 'var(--cm-bg)', border: '0', color: 'var(--cm-faint)' },
  '.cm-activeLine, .cm-activeLineGutter': { background: 'var(--cm-active)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--cm-accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    background: 'var(--cm-sel) !important',
  },
  '.cm-changedLine': { background: 'var(--cm-add) !important' },
  '.cm-deletedChunk': { background: 'var(--cm-del)', paddingLeft: '6px' },
  '.cm-deletedChunk del': { textDecoration: 'none', opacity: '.7' },
  '.cm-changedText, .cm-insertedLine .cm-changedText': { background: 'transparent' },
  '.cm-changeGutter': { width: '3px', paddingLeft: '2px' },
  '.cm-changedLineGutter': { background: 'var(--cm-accent)' },
  '.cm-deletedLineGutter': { background: 'var(--cm-red)' },
  '.cm-chunkButtons': { position: 'absolute', right: '12px', marginTop: '2px' },
  '.cm-chunkButtons button.cm-undo-change, .cm-deletedChunk .cm-chunkButtons button.cm-undo-change':
    {
      font: 'inherit',
      fontSize: '12px',
      fontFamily: 'var(--cm-ui)',
      padding: '2px 8px',
      borderRadius: '6px',
      border: '1px solid var(--cm-line)',
      background: 'var(--cm-bg)',
      color: 'var(--cm-ink)',
      cursor: 'pointer',
      margin: '2px 4px 2px 0',
    },
  '.cm-panels': {
    background: 'var(--cm-panel)',
    color: 'var(--cm-ink)',
    fontFamily: 'var(--cm-ui)',
  },
  '.cm-panels-top': { borderBottom: '1px solid var(--cm-line)' },
  '.cm-search input, .cm-search button': { fontFamily: 'var(--cm-ui)', fontSize: '13px' },
  '.cm-foldGutter span': { color: 'var(--cm-faint)' },
});

export const theme = [base, syntaxHighlighting(highlight)];
