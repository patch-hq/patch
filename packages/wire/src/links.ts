// The web and app addresses written in plain text: the one rule for what is a link, on every surface.

export interface TextSegment {
  text: string;
  /** Where the segment leads, or null for the words between links. */
  href: string | null;
}

const ADDRESS = /(?:\b(?:https?|patch):\/\/|(?<![\w./@-])www\.)[^\s<>"'`\\]+/gi;
const SENTENCE_END = new Set('.,;:!?*');
const OPENER: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** `raw` without what belongs to the sentence around it: its punctuation, and a bracket opened before the address. */
function address(raw: string): string {
  const balance: Record<string, number> = {};
  for (const c of raw) balance[c] = (balance[c] ?? 0) + 1;
  let end = raw.length;
  for (; end > 0; end--) {
    const last = raw[end - 1]!;
    const opener = OPENER[last];
    const unopened = opener !== undefined && balance[last]! > (balance[opener] ?? 0);
    if (!unopened && !SENTENCE_END.has(last)) break;
    balance[last]! -= 1;
  }
  return raw.slice(0, end);
}

/** `input` cut into links and the text between them; an address `opens` refuses stays text. */
export function splitLinks(input: string, opens: (href: string) => boolean): TextSegment[] {
  const out: TextSegment[] = [];
  let at = 0;
  for (const match of input.matchAll(ADDRESS)) {
    const text = address(match[0]);
    const href = /^www\./i.test(text) ? `http://${text}` : text;
    if (/(?:\/\/|www)$/i.test(text) || !opens(href)) continue;
    if (match.index > at) out.push({ text: input.slice(at, match.index), href: null });
    out.push({ text, href });
    at = match.index + text.length;
  }
  if (at < input.length) out.push({ text: input.slice(at), href: null });
  return out;
}
