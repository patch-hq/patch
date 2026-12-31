// Message markdown to elements: the library's pipeline called directly, and the cache of what it drew.

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import {
  AstRenderer,
  MarkdownIt,
  parser as mdParser,
  removeTextStyleProps,
  renderRules as defaultRenderRules,
  styles as defaultMdStyles,
  type ASTNode,
  type RenderRules,
} from 'react-native-markdown-display';
import { configureMarkdownIt } from '../../lib/markdownIt';
import { fenceBoxDrawing } from '../../lib/boxDrawing';
import { leafRules } from './rules';

// ── Real caching, not a component wrapper ──────────────────────────────────
//
// `<Markdown>` is `React.memo`'d, but memo only skips re-render for an
// ALREADY-MOUNTED instance with unchanged props — it does nothing for a
// fresh mount, which is what "leave a chat, come back" always produces
// (react-navigation unmounts a popped screen; that's the platform, not a
// bug of ours). Wrapping a cached RESULT in `<Markdown>` again — tried
// first — doesn't help either: React still calls `Markdown`'s own render
// body (a full markdown-it parse + AST-to-element walk) on every fresh
// mount, no matter whose element object is sitting above it.
//
// The only way to actually skip that work on a repeat view is to cache what
// `Markdown` produces INSTEAD of the component — call its own pipeline
// directly and keep the finished element. `parser`, `AstRenderer`,
// `renderRules`, `MarkdownIt`, `styles` and `removeTextStyleProps` are all
// genuine top-level exports of the library (its own index.js
// `export {...}` block — types/react-native-markdown-display.d.ts fills in
// two of them the package's own .d.ts omits, and fixes `AstRenderer`'s
// constructor arity, which is also wrong there). This is the library's
// public surface, not its internals — `Markdown` itself is built from
// exactly these same pieces (see its index.js `getRenderer`/`getStyle`,
// reproduced below).
//
// One shared markdown-it instance: parsing doesn't depend on style, so
// there's no reason to build a fresh parser per message. `Markdown` itself
// does, incidentally — its `markdownit` prop defaults to a freshly
// constructed one on every render it isn't given — but that's the library
// being slightly wasteful under its own component API, not something this
// direct path needs to copy.
const markdownIt = configureMarkdownIt(MarkdownIt({ typographer: true, linkify: true }));

// Reproduces `getStyle` from the library's index.js (not itself exported —
// these ~15 lines are the whole of it): merge OUR style keys over the
// library's own defaults, then derive the `_VIEW_SAFE_*` variants
// `AstRenderer` needs for its View-vs-Text style split.
function buildMergedStyles(style: Record<string, object>): Record<string, object> {
  const merged: Record<string, object> = {};
  for (const key of Object.keys(style)) {
    merged[key] = { ...(StyleSheet.flatten(style[key]) as object) };
  }
  for (const key of Object.keys(defaultMdStyles)) {
    merged[key] = {
      ...defaultMdStyles[key],
      ...(StyleSheet.flatten(style[key]) as object),
    };
  }
  for (const key of Object.keys(merged)) {
    merged[`_VIEW_SAFE_${key}`] = removeTextStyleProps(merged[key] as object);
  }
  return StyleSheet.create(merged);
}

// `Markdown`'s default image/renderer knobs (index.js's own defaults for the
// props ChatMarkdown never sets) — kept identical so the built renderer
// behaves exactly as `<Markdown style rules>{content}</Markdown>` would.
const DEFAULT_ALLOWED_IMAGE_HANDLERS = [
  'data:image/png;base64',
  'data:image/gif;base64',
  'data:image/jpeg;base64',
  'https://',
  'http://',
];
const topLevelMaxExceededItem = <Text key="dotdotdot">...</Text>;

// The library's own .d.ts declares `AstRenderer`'s constructor as
// `(renderRules, style?)` — two params — but the real (pinned 7.0.2) class
// takes eight, and `Markdown` itself always constructs one with all eight
// (index.js `getRenderer`). TS declaration merging can't widen an existing
// class constructor (tried in types/react-native-markdown-display.d.ts,
// silently lost to the original), so the real arity is typed once here,
// locally, rather than reached past with a cast at every call site.
type AstRendererCtor = new (
  renderRules: RenderRules,
  style: unknown,
  onLinkPress: ((url: string) => boolean) | undefined,
  maxTopLevelChildren: number | null,
  topLevelMaxExceededItem: React.ReactNode,
  allowedImageHandlers: string[],
  defaultImageHandler: string,
  debugPrintTree: boolean,
) => AstRenderer;
const FullAstRenderer = AstRenderer as unknown as AstRendererCtor;

// One `AstRenderer` per distinct (style, rules) combination — in practice
// two: the ink-on-paper assistant bubble and the white-on-green user one.
// Unbounded is fine: this is bounded by how many distinct THEMES × bubble
// colours exist, not by how many messages there are.
const rendererCache = new Map<string, AstRenderer>();

function rendererFor({ key, style, selectable }: MarkdownVariant): AstRenderer {
  const existing = rendererCache.get(key);
  if (existing) return existing;
  const renderer = new FullAstRenderer(
    { ...defaultRenderRules, ...leafRules(selectable) },
    buildMergedStyles(style),
    undefined,
    null,
    topLevelMaxExceededItem,
    DEFAULT_ALLOWED_IMAGE_HANDLERS,
    'https://',
    false,
  );
  rendererCache.set(key, renderer);
  return renderer;
}

// The actual expensive step — markdown-it parse + AST build + AST-to-element
// walk — cached by content AND style variant. A message rendered once (this
// app session) is never reparsed again, regardless of how many times its
// containing screen mounts and unmounts: this is what "revisiting a chat is
// instant" (spec/15) actually requires, not a hide-the-cost trick.
//
// Capped so a long-running session doesn't accumulate one entry per message
// ever seen; FIFO on a Map (insertion order) is enough — this is a "don't
// redo work already done this session" cache, not an LRU trying to guess
// what's worth keeping.
const RENDER_CACHE_LIMIT = 2000;
const renderCache = new Map<string, React.ReactElement>();

// `parser`'s own .d.ts declares its renderer param as taking one node, but it
// is always called with the whole AST array, which is what `AstRenderer.render`
// accepts. Typed once here rather than cast at the call site.
type MarkdownParserFn = (
  source: string,
  renderer: (nodes: ASTNode[]) => ReturnType<AstRenderer['render']>,
  markdownIt: unknown,
) => React.ReactElement;
const parseMarkdown = mdParser as unknown as MarkdownParserFn;

/**
 * Key each node by its place. The library gives every node a new key on every parse, so a text drawn again after a
 * word was added had all its native views destroyed and made again.
 */
function keyByPosition(nodes: ASTNode[]): ASTNode[] {
  return nodes.map((node) => ({
    ...node,
    key: `${node.index}_${node.type}`,
    children: keyByPosition(node.children),
  }));
}

/** What decides how a text is drawn besides the text itself; `key` names the combination. */
export interface MarkdownVariant {
  key: string;
  style: Record<string, object>;
  selectable: boolean;
}

/** Draw `content` now, keeping nothing. */
export function renderMarkdown(content: string, variant: MarkdownVariant): React.ReactElement {
  const { render } = rendererFor(variant);
  const body = parseMarkdown(
    fenceBoxDrawing(content),
    (nodes) => render(keyByPosition(nodes)),
    markdownIt,
  );
  return React.cloneElement(body, { key: 'body' });
}

/** Draw a finished text, or hand back what it drew last time. */
export function renderMarkdownCached(
  content: string,
  variant: MarkdownVariant,
): React.ReactElement {
  const cacheKey = `${variant.key}\u0000${content}`;
  const cached = renderCache.get(cacheKey);
  if (cached) return cached;
  const element = renderMarkdown(content, variant);
  if (renderCache.size >= RENDER_CACHE_LIMIT) {
    const oldest = renderCache.keys().next().value;
    if (oldest !== undefined) renderCache.delete(oldest);
  }
  renderCache.set(cacheKey, element);
  return element;
}
