// Renders chat message text as Markdown on mobile (spec/15 § Chat detail:
// "Message text renders as Markdown … not raw asterisks/backticks"). Uses
// react-native-markdown-display (pure JS — no native module) so headings,
// bold/italic, inline + fenced code, lists and links render as real RN nodes.
//
// `color` is the base text colour so the same renderer works on both the
// ink-on-paper assistant bubble and the white-on-green user bubble.

import React from 'react';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';
import { renderMarkdownCached } from './markdown/render';
import { TABLE_CELL_MIN_WIDTH } from './markdown/rules';
import { StreamingMarkdown } from './markdown/StreamingMarkdown';

// The library's `flex: 1` counts an item's text as zero wide, so a bubble sized
// to its content shrank to the bullet and wrapped the text a letter per line.
const LIST_CONTENT = { flex: 0, flexGrow: 1, flexShrink: 1 };

export function ChatMarkdown({
  content,
  color,
  onGreen = false,
  selectable = true,
  streaming = false,
}: {
  content: string;
  color: string;
  onGreen?: boolean;
  /** Leaf text takes the OS selection long-press (see `leafRules`). */
  selectable?: boolean;
  /** The text is still being written: each update draws only what it can have changed. */
  streaming?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  // Code backgrounds differ by ground: a soft hairline tint on the page, a
  // translucent wash on a solid accent fill so code stays legible either way.
  const codeBg = onGreen ? colors.codeOnAccent : colors.lineSoft;
  const blockBg = onGreen ? colors.codeOnAccent : colors.paperRaised;
  const codeFg = onGreen ? colors.onAccent : colors.ink2;
  const styles = {
    body: { color, fontSize: 16, fontFamily: fonts.body },
    paragraph: { marginTop: 0, marginBottom: space.sm, color },
    strong: { fontFamily: fonts.bodyBold, color },
    em: { fontStyle: 'italic' as const, color },
    heading1: { color, fontFamily: fonts.bodyBold, fontSize: 20, marginBottom: 4 },
    heading2: { color, fontFamily: fonts.bodyBold, fontSize: 18, marginBottom: 4 },
    heading3: { color, fontFamily: fonts.bodyBold, fontSize: 16, marginBottom: 4 },
    bullet_list: { marginBottom: 4 },
    ordered_list: { marginBottom: 4 },
    list_item: { color, flexDirection: 'row' as const, maxWidth: '100%' as const },
    bullet_list_content: LIST_CONTENT,
    ordered_list_content: LIST_CONTENT,
    link: {
      color: onGreen ? colors.onAccent : colors.leaf,
      textDecorationLine: 'underline' as const,
    },
    code_inline: {
      fontFamily: fonts.mono,
      fontSize: textMin,
      color: codeFg,
      backgroundColor: codeBg,
      borderRadius: 4,
      paddingHorizontal: 4,
    },
    code_block: {
      fontFamily: fonts.mono,
      fontSize: textMin,
      color: codeFg,
      backgroundColor: blockBg,
      borderWidth: 1,
      borderColor: colors.lineSoft,
      borderRadius: radii.radius,
      padding: space.md,
    },
    // The library's default is a #F5F5F5 box: pale ink on near-white in dark.
    blockquote: {
      color,
      backgroundColor: blockBg,
      borderColor: colors.divider,
      borderLeftWidth: 3,
      borderRadius: radii.sm / 2,
      paddingHorizontal: space.md,
      marginLeft: 0,
    },
    table: {
      borderWidth: 1,
      borderColor: colors.tableLine,
      borderRadius: radii.sm / 2,
      flexGrow: 1,
    },
    th: { flex: 1, padding: 5, minWidth: TABLE_CELL_MIN_WIDTH },
    td: { flex: 1, padding: 5, minWidth: TABLE_CELL_MIN_WIDTH },
    thead: { backgroundColor: colors.tableHead },
    tr: { borderBottomWidth: 1, borderColor: colors.tableLine, flexDirection: 'row' as const },
    tr_stripe: { backgroundColor: colors.tableStripe },
    fence: {
      fontFamily: fonts.mono,
      fontSize: textMin,
      color: codeFg,
      backgroundColor: blockBg,
      borderWidth: 1,
      borderColor: colors.lineSoft,
      borderRadius: radii.radius,
      padding: space.md,
    },
  };
  // Every input that changes what gets rendered, joined with a separator
  // that can't appear inside any of them (colours are hex/rgba strings) — a
  // theme switch (light/dark) changes `colors.*` and so correctly misses
  // the cache rather than serving stale colours from the other theme.
  const key = `${color}\u0000${onGreen}\u0000${codeBg}\u0000${blockBg}\u0000${codeFg}\u0000${colors.tableLine}\u0000${selectable}`;
  const variant = { key, style: styles, selectable };
  return streaming ? (
    <StreamingMarkdown key={key} content={content} variant={variant} />
  ) : (
    renderMarkdownCached(content, variant)
  );
}
