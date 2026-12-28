// The file editor's WebView page (spec/15 § Files): CodeMirror from `@patch/editor`, bundled into the app
// (`vendor/editorAssets.ts`, from `editor-page/page.ts`) so nothing loads from the network.
//
// Page → app messages go through `ReactNativeWebView.postMessage` as JSON and are validated by
// `parsePageMessage`; app → page commands go through `injectJavaScript` against `window.__patch`
// (`pageCall`). The page's colours are CSS variables handed over by `editorTheme`, so it follows the
// app's light/dark scheme without being rebuilt.

import { z } from 'zod';
import { EDITOR_JS } from '../../vendor/editorAssets';
import { textMin, type ThemeColors } from './theme';

const PageMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  /** The text changed; read it with a `text` command, or wait for the page to offer it. */
  z.object({ type: z.literal('dirty') }),
  /** The text, answering command `id`, or offered after a typing pause (id 0). */
  z.object({ type: z.literal('text'), id: z.number().int(), text: z.string() }),
  z.object({ type: z.literal('cursor'), line: z.number().int(), col: z.number().int() }),
  z.object({ type: z.literal('scroll'), top: z.number() }),
  z.object({ type: z.literal('chunks'), count: z.number().int() }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type PageMessage = z.infer<typeof PageMessage>;

/** Decode one message from the page. NO FALLBACK: an unknown message throws, naming what arrived. */
export function parsePageMessage(raw: string): PageMessage {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`editor page sent something that is not JSON: ${raw.slice(0, 80)}`);
  }
  const parsed = PageMessage.safeParse(json);
  if (!parsed.success) throw new Error(`editor page sent an unknown message: ${raw.slice(0, 80)}`);
  return parsed.data;
}

export type PageCommand =
  | {
      type: 'open';
      path: string;
      doc: string;
      baseline: string | null;
      line?: number;
      /** How far down to open, over where `line` alone would put it. */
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

/** The JavaScript that delivers one command, for `injectJavaScript`. */
export const pageCall = (command: PageCommand): string =>
  `window.__patch.receive(${JSON.stringify(command)});true;`;

/** The editor's colours from the app palette (names: packages/editor `THEME_VARIABLES`). */
export function editorTheme(c: ThemeColors): PageCommand {
  return {
    type: 'theme',
    vars: {
      '--cm-bg': c.paperRaised,
      '--cm-ink': c.ink,
      '--cm-faint': c.inkFaint,
      '--cm-accent': c.leaf,
      '--cm-red': c.red,
      '--cm-line': c.divider,
      '--cm-panel': c.paper,
      '--cm-active': 'transparent',
      '--cm-sel': c.accentSoft,
      '--cm-add': c.diffAdd,
      '--cm-del': c.diffDel,
      '--cm-kw': c.permission,
      '--cm-str': c.leaf,
      '--cm-num': c.waiting,
      '--cm-fn': c.ink2,
      '--cm-type': c.waiting,
      '--cm-prop': c.ink2,
      '--cm-code': c.waiting,
      '--cm-mono': 'ui-monospace, monospace',
      '--cm-font': 'ui-monospace, monospace',
      '--cm-ui': 'system-ui, sans-serif',
      '--cm-size': `${textMin}px`,
    },
  };
}

// Undo change gets a row of its own, as wide as the screen and pinned to it past the line numbers: on a
// phone, where long lines scroll sideways, its desktop place at the right edge of the text is off screen.
const GUTTER_PX = 41;
const PAGE_CSS = [
  'html,body,#editor{margin:0;height:100%;overflow:hidden;background:var(--cm-bg)}',
  `.cm-chunkButtons{position:sticky!important;left:${GUTTER_PX}px;width:calc(100vw - ${GUTTER_PX}px);box-sizing:border-box;display:flex;justify-content:flex-end;padding-right:8px;margin:0!important}`,
].join('');

/** The whole page, as an inline HTML document; the same for every file and scheme. */
export const EDITOR_PAGE = [
  '<!DOCTYPE html><html><head><meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">',
  `<style>${PAGE_CSS}</style>`,
  '</head><body><div id="editor"></div>',
  `<script>${EDITOR_JS}</script>`,
  '</body></html>',
].join('');
