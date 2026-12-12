// What a voice says of a written reply (spec/07 § What a call skips). One step,
// used by every voice path: direct calls, the Local voice agent, the host's
// voice sessions and what is pushed into a hosted voice agent's conversation.
//
// The skip list is explicit. Each entry below is dropped silently, with no
// spoken marker; anything not on it is read. Markdown's own marks (headings,
// emphasis, list and quote markers, rules, inline-code backticks) are layout,
// not content: they go and their words are read.

/** The skip list, in the order the rules run. Each has its own test. */
export const SPEECH_SKIPS = [
  'code block',
  'table',
  'image',
  'link target',
  'link reference definition',
  'bare URL',
  'emoji and symbols',
] as const;

/**
 * Emoji and the symbols a voice cannot say: pictographs, regional-indicator flags, keycaps, skin
 * tones, joiners and variation selectors, dingbats, arrows and misc symbols. Also run on text at the
 * boundary of every speech engine, so none of them speaks (or spells out) a glyph.
 */
export function withoutSymbols(text: string): string {
  return text.replace(
    /[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}⃣‍︀-️\u{2190}-\u{21FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/gu,
    '',
  );
}

const FENCE = /^\s{0,3}(```|~~~)/;
/** A table's separator row: pipes, dashes and colons only, with at least one dash and one pipe. */
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;
/** A table row written with a leading pipe. */
const TABLE_ROW = /^\s*\|/;

/** Drop code blocks and tables, line by line. An unclosed fence drops everything after it. */
function withoutBlocks(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const opens = FENCE.exec(line);
    if (fence !== null) {
      if (opens !== null && opens[1] === fence) fence = null;
      continue;
    }
    if (opens !== null) {
      fence = opens[1]!;
      continue;
    }
    if (TABLE_ROW.test(line) || TABLE_SEPARATOR.test(line)) continue;
    // A table without outer pipes: its header is the line above a separator row.
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && TABLE_SEPARATOR.test(next)) continue;
    // Its body rows follow the separator until a line with no pipe.
    if (line.includes('|') && tableBodyAbove(lines, i)) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** Whether line `i` continues a table whose separator row is above it. */
function tableBodyAbove(lines: string[], i: number): boolean {
  for (let j = i - 1; j >= 0; j--) {
    const l = lines[j]!;
    if (TABLE_SEPARATOR.test(l)) return true;
    if (!l.includes('|')) return false;
  }
  return false;
}

/** Markdown → the plain text a voice reads, with everything on the skip list dropped. */
export function speakableText(markdown: string): string {
  let t = withoutBlocks(markdown);
  // Images, alt text and all.
  t = t.replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ');
  t = t.replace(/!\[[^\]]*\]\[[^\]]*\]/g, ' ');
  // Links: the label is read, the target is not. The target may hold one level of parentheses.
  t = t.replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  // Link reference definitions: `[id]: https://…`.
  t = t.replace(/^\s{0,3}\[[^\]]+\]:\s*\S+.*$/gm, '');
  // Autolinks and bare URLs.
  t = t.replace(/<(?:https?|ftp|mailto):[^>\s]*>/gi, ' ');
  // A URL's own trailing full stop or comma ends the sentence around it, so it stays.
  t = t.replace(
    /\b(?:(?:https?|ftp):\/\/|www\.)(?:[^\s<>()]|\([^\s<>()]*\))*(?:[^\s<>().,;:!?'"]|\([^\s<>()]*\))/gi,
    ' ',
  );
  // Inline code: the words are read, the backticks are not.
  t = t.replace(/`([^`]+)`/g, '$1');
  // Headings: the words, ending as a sentence so they are read as one.
  t = t.replace(/^\s{0,3}#{1,6}\s+(.*?)[.:]?\s*$/gm, '$1.');
  // Blockquote markers.
  t = t.replace(/^\s{0,3}>\s?/gm, '');
  // Horizontal rules.
  t = t.replace(/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/gm, ' ');
  // List markers.
  t = t.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');
  // Emphasis and strikethrough marks.
  t = t.replace(/(\*\*|~~|\*)/g, '');
  // Underscores only where they open or close a word: `my_file_name.ts` keeps its own.
  t = t.replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '');
  t = withoutSymbols(t);
  return t
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,;:!?])/g, '$1')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}
