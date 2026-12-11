// The edits behind a prompt box's toolbar. Each is a pure function of the text
// and the selection, so the toolbar and its tests need no DOM.

export interface TextEdit {
  text: string;
  start: number;
  end: number;
}

export type MarkdownEdit = (text: string, start: number, end: number) => TextEdit;

/** Wrap the selection in `mark`, or take it off again when it is already wrapped. */
export function wrap(mark: string): MarkdownEdit {
  return (text, start, end) => {
    const n = mark.length;
    const inside = text.slice(start, end);
    if (text.slice(start - n, start) === mark && text.slice(end, end + n) === mark) {
      return {
        text: text.slice(0, start - n) + inside + text.slice(end + n),
        start: start - n,
        end: end - n,
      };
    }
    return {
      text: text.slice(0, start) + mark + inside + mark + text.slice(end),
      start: start + n,
      end: end + n,
    };
  };
}

/** The lines the selection touches, as [from, to) offsets into `text`. */
function lineSpan(text: string, start: number, end: number): [number, number] {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  const stop = text.indexOf('\n', end > start && text[end - 1] === '\n' ? end - 1 : end);
  return [from, stop === -1 ? text.length : stop];
}

/** Give each selected line a prefix from `prefixOf(index)`, or remove them all when every line has one. */
function prefixLines(
  prefixOf: (i: number) => string,
  has: RegExp,
  strip: RegExp = has,
): MarkdownEdit {
  return (text, start, end) => {
    const [from, to] = lineSpan(text, start, end);
    const lines = text.slice(from, to).split('\n');
    const all = lines.every((l) => has.test(l));
    const next = lines.map((l, i) =>
      all ? l.replace(strip, '') : prefixOf(i) + l.replace(strip, ''),
    );
    const joined = next.join('\n');
    return {
      text: text.slice(0, from) + joined + text.slice(to),
      start: from,
      end: from + joined.length,
    };
  };
}

export const bold = wrap('**');
export const italic = wrap('_');
export const heading = prefixLines(() => '## ', /^## /, /^#{1,6} /);
export const bullets = prefixLines(() => '- ', /^[-*] /, /^([-*]|\d+\.) /);
export const numbered = prefixLines((i) => `${i + 1}. `, /^\d+\. /, /^([-*]|\d+\.) /);
