// The tokens a message's text can hold that are drawn as chips (spec/14 § Composer — Skill chips, File
// references): `/<skill>` and `@"<path>"`. A chip is only how the text is drawn; the text is what is
// stored and sent. A path is always quoted, so an `@name` typed by hand is never taken for a file.

import { activeToken, type ActiveToken } from '@patch/wire';

/** A completed token: `end` is right after it, before whatever closes or follows it. */
export type ChipToken = { start: number; end: number } & (
  | { kind: 'skill'; name: string }
  /** `path` is relative to the chat's folder; a folder's ends in `/`. */
  | { kind: 'file'; path: string }
);

const NAME_PATTERN = '[A-Za-z][\\w-]*';
const FILE_PATTERN = '@"((?:[^"\\\\\\n]|\\\\.)+)"';

const unescapePath = (escaped: string): string => {
  'worklet';
  return escaped.replace(/\\(.)/g, '$1');
};

/** The token that names `path`. */
export const fileToken = (path: string): string => `@"${path.replace(/["\\]/g, '\\$&')}"`;

/**
 * Every chip in `text`, in order: a `/<name>` that begins a word, is closed by whitespace and is in
 * `knownNames`, and an `@"<path>"` that begins a word.
 */
export function findChipTokens(text: string, knownNames: ReadonlySet<string>): ChipToken[] {
  'worklet';
  const re = new RegExp(`(^|\\s)(?:/(${NAME_PATTERN})(?=\\s)|${FILE_PATTERN})`, 'g');
  const out: ChipToken[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const at = { start: m.index + m[1]!.length, end: re.lastIndex };
    if (m[3] !== undefined) out.push({ ...at, kind: 'file', path: unescapePath(m[3]) });
    else if (knownNames.has(m[2]!)) out.push({ ...at, kind: 'skill', name: m[2]! });
  }
  return out;
}

/**
 * The chip a Backspace at `cursor` removes whole, with the one whitespace character after it, or
 * `null`. A file's closing quote ends it; a skill's name can still be edited until that whitespace.
 */
export function chipEndingAt(
  text: string,
  cursor: number,
  knownNames: ReadonlySet<string>,
): ChipToken | null {
  const spaced = /\s/.test(text.charAt(cursor - 1));
  return (
    findChipTokens(text, knownNames).find((c) =>
      spaced ? c.end === cursor - 1 : c.kind === 'file' && c.end === cursor,
    ) ?? null
  );
}

/** The `@` token being typed at `cursor`; none inside a chip, whose own `@` is not being typed. */
export function activeFileToken(
  text: string,
  cursor: number,
  chips: readonly ChipToken[],
): ActiveToken | null {
  const token = activeToken(text, cursor, '@');
  return token !== null && chips.some((c) => c.start <= token.start && token.start < c.end)
    ? null
    : token;
}

/**
 * Replace the active token running from `tokenStart` to `cursor` with `token` and a space, and report
 * where the cursor belongs afterwards: after that space, ahead of whatever followed the token.
 */
export function spliceCompletion(
  text: string,
  tokenStart: number,
  cursor: number,
  token: string,
): { text: string; cursor: number } {
  const before = `${text.slice(0, tokenStart)}${token} `;
  return { text: before + text.slice(cursor), cursor: before.length };
}

/**
 * The stretches of a markdown message a chip link must not be written into:
 * code (fenced with backticks or tildes, closed or not; indented four spaces
 * after a blank line; inline spans of any backtick count) and links, whose
 * text a second link would break. Ranges are [start, end) offsets.
 */
function protectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  // Block code, line by line.
  const lines = text.split('\n');
  let at = 0;
  let fence: { char: string; len: number; start: number } | null = null;
  let prevBlank = true;
  let inIndented = false;
  for (const line of lines) {
    const lineEnd = at + line.length;
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence.char === '`' ? '`' : '~'}{${fence.len},}\\s*$`);
      if (close.test(line)) {
        ranges.push([fence.start, lineEnd]);
        fence = null;
      }
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      const indented = /^( {4}|\t)/.test(line) && line.trim() !== '';
      if (open) {
        fence = { char: open[1]!.charAt(0), len: open[1]!.length, start: at };
        inIndented = false;
      } else if (indented && (prevBlank || inIndented)) {
        ranges.push([at, lineEnd]);
        inIndented = true;
      } else if (line.trim() !== '') {
        inIndented = false;
      }
    }
    prevBlank = line.trim() === '';
    at = lineEnd + 1;
  }
  // An unclosed fence runs to the end, as markdown draws it.
  if (fence) ranges.push([fence.start, text.length]);
  const inBlock = (i: number): boolean => ranges.some(([a, b]) => i >= a && i < b);
  // Inline code: a run of N backticks closed by the next run of exactly N.
  const ticks = /`+/g;
  const runs: Array<{ i: number; n: number }> = [];
  for (let m = ticks.exec(text); m; m = ticks.exec(text)) {
    if (!inBlock(m.index)) runs.push({ i: m.index, n: m[0].length });
  }
  for (let r = 0; r < runs.length; r++) {
    const open = runs[r]!;
    const close = runs.slice(r + 1).find((c) => c.n === open.n);
    if (!close) continue;
    ranges.push([open.i, close.i + close.n]);
    r = runs.indexOf(close);
  }
  // Links and autolinks: `[text](url)`, `[text][ref]`, `<scheme:...>`.
  const links = /\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])|<[A-Za-z][\w+.-]*:[^>\s]*>/g;
  for (let m = links.exec(text); m; m = links.exec(text)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

/** What a sent message's tokens are rewritten to: `[…](patch-skill:<name>)`, `[…](patch-file:<path>)`. */
export const SKILL_HREF_PREFIX = 'patch-skill:';
const FILE_HREF_PREFIX = 'patch-file:';

/** The path a sent message's file link names, or `null` for any other link. */
export const filePathOfHref = (href: string): string | null =>
  href.startsWith(FILE_HREF_PREFIX)
    ? decodeURIComponent(href.slice(FILE_HREF_PREFIX.length))
    : null;

/** `path` with nothing in it that markdown reads: brackets would end the link early. */
const hrefPath = (path: string): string =>
  encodeURIComponent(path).replace(/[()*_~]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

/**
 * Rewrite every known `/<name>` and every `@"<path>"` in a SENT message into a markdown link for the
 * transcript to draw as a chip (spec/14 § Skill chips in sent messages). A name may end the text (a sent
 * message has no trailing space), and either may sit in brackets, quotes or emphasis, or before
 * punctuation; code and existing links are left alone.
 */
export function linkChipTokens(text: string, knownNames: ReadonlySet<string>): string {
  // Before the token: the start, whitespace, an opening bracket, a quote or an emphasis mark. After a
  // name: anything that cannot continue a name or a path, so `/plant's` links and `/plant/x` does not.
  const re = new RegExp(
    `(^|[\\s("'*_\u201c\u2018])(?:/(${NAME_PATTERN})(?![\\w/-])|${FILE_PATTERN})`,
    'g',
  );
  if (!re.test(text)) return text;
  re.lastIndex = 0;
  const guarded = protectedRanges(text);
  return text.replace(re, (m, pre: string, name: string, file: string, offset: number) => {
    const start = offset + pre.length;
    if (guarded.some(([a, b]) => start >= a && start < b)) return m;
    if (file !== undefined) {
      const path = hrefPath(unescapePath(file));
      return `${pre}[${path}](${FILE_HREF_PREFIX}${path})`;
    }
    return knownNames.has(name) ? `${pre}[/${name}](${SKILL_HREF_PREFIX}${name})` : m;
  });
}

/**
 * A skill's name as a sent message shows it (spec/14 § Skill chips in sent
 * messages): `process-bits` → `Process bits`. Hyphens and underscores become
 * spaces and the first letter is capitalised; nothing else changes, so a name
 * with capitals of its own keeps them.
 */
export function skillLabel(name: string): string {
  const spaced = name.replace(/[-_]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
