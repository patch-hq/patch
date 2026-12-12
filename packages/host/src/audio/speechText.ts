// Speech-text helpers for streaming TTS (spec/07 § Voice reply).
//
// What a voice reads of a reply is `speakableText` from `@patch/wire/speakable`,
// the one skip list every voice path uses (spec/07 § What a call skips).
// `extractSentences` pulls COMPLETE sentences out of a growing stream buffer so
// each can be synthesised the moment it's whole, while the model is still
// generating later text (the streaming-TTS win).

import { speakableText } from '@patch/wire/speakable';

export { withoutSymbols } from '@patch/wire/speakable';

/** Markdown → plain text suitable for TTS, with the skip list dropped. */
export const stripMarkdownForSpeech = speakableText;

/**
 * Pull complete sentences out of a growing stream buffer. A sentence is
 * complete at `.`/`!`/`?` FOLLOWED by whitespace (so "3.14" and "e.g." mid-word
 * don't split prematurely) or at a newline (lists/headings speak as units). A
 * fenced code block is one unit from its opening fence to its closing one, so
 * the skip list sees it whole; until it closes, nothing from it is returned.
 * The trailing partial is returned as `rest` to carry forward until more
 * arrives — flush it explicitly at turn end.
 */
export function extractSentences(buffer: string): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    if (i === 0 || buffer[i - 1] === '\n') {
      const fence = /^[ \t]{0,3}(```|~~~)/.exec(buffer.slice(i));
      if (fence !== null) {
        const close = new RegExp(`\\n[ \\t]{0,3}${fence[1]}[^\\n]*\\n`, 'g');
        close.lastIndex = i;
        const m = close.exec(buffer);
        if (m === null) break;
        const end = m.index + m[0].length;
        const block = buffer.slice(start, end).trim();
        if (block) sentences.push(block);
        start = end;
        i = end - 1;
        continue;
      }
    }
    const c = buffer[i];
    const next = buffer[i + 1];
    const boundary =
      c === '\n' ||
      ((c === '.' || c === '!' || c === '?') && (next === ' ' || next === '\n' || next === '\t'));
    if (boundary) {
      const s = buffer.slice(start, i + 1).trim();
      if (s) sentences.push(s);
      start = i + 1;
    }
  }
  return { sentences, rest: buffer.slice(start) };
}
