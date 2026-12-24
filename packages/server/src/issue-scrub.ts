// Scrubbing for anything that leaves this install in a GitHub issue.
//
// The issue filer sends an ALLOWLIST of fields (see issue-filer.ts) and then
// runs every free-text one through `scrub`, which removes what can identify a
// person or a machine: home-directory paths, emails, hostnames and URLs, IP
// addresses, credentials and long opaque ids. It is a second line of defence;
// the first is that prompts and chat content are never fields at all.

const MAX_LINE = 400;

const RULES: [RegExp, string][] = [
  // Credentials first, so a token inside a URL or path is gone before they are cut up.
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '<token>'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '<token>'],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, '<token>'],
  [/\bAIza[A-Za-z0-9_-]{35}\b/g, '<token>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '<token>'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <token>'],
  [
    /\b(token|secret|password|passwd|api[_-]?key|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
    '$1$2<redacted>',
  ],
  [/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s)"'<>]+/g, '<url>'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, '<email>'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>'],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '<ip>'],
  // Home directories on each OS: keep the path below the user's folder only.
  [/\/(?:home|Users)\/[^/\s)]+/g, '~'],
  [/[A-Za-z]:\\Users\\[^\\\s)]+/g, '~'],
];

/** UUIDs, ULIDs, long hex and long opaque runs. */
const ID_PATTERNS = [
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b[0-9A-HJKMNP-TV-Z]{26}\b/g,
  /\b[0-9a-f]{24,}\b/gi,
  /\b[A-Za-z0-9+/_-]{40,}={0,2}/g,
];

/** What an id is replaced by; a report passes a pseudonym so one id can be followed across lines. */
export type IdReplacer = (id: string) => string;

/** The same removals as `scrub`, with every line kept whole (a log line is often longer than an issue line). */
export function scrubUncut(text: string, id: IdReplacer = () => '<id>'): string {
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  for (const re of ID_PATTERNS) out = out.replace(re, id);
  return out;
}

/** The only keys a string may sit under in a published log line: they say what happened, not what was said. */
const STRUCTURAL_KEYS = new Set([
  'time',
  't',
  'ts',
  'level',
  'msg',
  'component',
  'module',
  'surface',
  'surfaceKind',
  'kind',
  'type',
  'op',
  'code',
  'status',
  'method',
  'route',
  'version',
  'serverVersion',
  'model',
  'backend',
  'provider',
  'mode',
  'channel',
]);
const ID_KEY = /^ids?$|Ids?$/;
const FIELD_NAME = /^[A-Za-z_$][A-Za-z0-9_$-]{0,39}$/;

function stackFrames(stack: string): string {
  return stack
    .split('\n')
    .filter((l) => /^\s*at\s/.test(l))
    .join('\n');
}

function scrubField(key: string, value: unknown, id: IdReplacer): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => scrubField(key, v, id)).filter((v) => v !== undefined);
  }
  if (typeof value === 'object' && value !== null) {
    // A key that is not a field name is data (a title, a path): it says no more than its value would.
    return Object.fromEntries(
      Object.entries(value).map(([k, v], i) => [
        FIELD_NAME.test(k) ? k : `<key ${i + 1}>`,
        scrubField(k, v, id),
      ]),
    );
  }
  if (typeof value !== 'string') return value;
  if (ID_KEY.test(key)) return id(value);
  if (key === 'stack') return stackFrames(value);
  return STRUCTURAL_KEYS.has(key) ? value : undefined;
}

/**
 * A parsed log line with every string dropped unless its key is structural:
 * numbers and booleans pass, ids are replaced whole, a stack keeps its frames.
 */
export function scrubFields(line: unknown, id: IdReplacer): unknown {
  return scrubField('', line, id);
}

/** Remove identifying and credential-like text; cut each line to a sane length. */
export function scrub(text: string): string {
  return scrubUncut(text)
    .split('\n')
    .map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)}…` : l))
    .join('\n');
}

/** Scrub, then keep only the first `max` characters. */
export function scrubTo(text: string, max: number): string {
  const s = scrub(text);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** The first stack frame that is not the message line, line/column removed. */
export function topFrame(stack: string | undefined): string {
  if (!stack) return '';
  const frame = stack.split('\n').find((l) => /^\s*at\s/.test(l));
  return frame ? scrub(frame.trim()).replace(/:\d+(:\d+)?\)?$/, '') : '';
}

/** A message with the parts that vary between occurrences flattened, for fingerprinting. */
export function normaliseMessage(message: string): string {
  return scrub(message.split('\n')[0] ?? '')
    .replace(/\d+/g, 'N')
    .slice(0, 200);
}

/**
 * A log line that is not JSON has no fields to choose between, so only the two
 * shapes known to carry no content pass: the desktop's `ui.log` line (it starts
 * with a timestamp) and a stack frame. Anything else keeps only an error's name.
 */
export function allowedText(line: string): string {
  if (line === '' || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s/.test(line) || /^\s+at\s/.test(line))
    return line;
  const error = /^(?:Uncaught )?([A-Za-z]*(?:Error|Exception))\b/.exec(line);
  return error ? `${error[1]}: <left out>` : '<line left out>';
}
