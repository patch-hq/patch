// "Only when" rows and the filter they stand for. The stored filter stays the
// one JSONata expression it always was: rows compile to it, and a saved filter
// the rows cannot say is shown as the expression, never rewritten.

export type ConditionOp = 'is' | 'is not' | 'contains' | 'exists';

export interface Condition {
  /** A path into the request body, or `headers.<name>` for a header. */
  field: string;
  op: ConditionOp;
  value: string;
}

export const CONDITION_OPS: ReadonlyArray<readonly [ConditionOp, string]> = [
  ['is', 'is'],
  ['is not', 'is not'],
  ['contains', 'contains'],
  ['exists', 'exists'],
];

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A field as JSONata: body fields live under `payload`, header names are quoted. */
function path(field: string): string {
  const segments = field.split('.');
  const root = segments[0] === 'headers' ? [] : ['payload'];
  return [...root, ...segments.map((s) => (IDENT.test(s) ? s : JSON.stringify(s)))].join('.');
}

/** The inverse of `path`, or null when the text is not a plain path. */
function fieldOf(expr: string): string | null {
  const parts = expr.match(
    /^(?:[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*")(?:\.(?:[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*"))*$/,
  );
  if (!parts) return null;
  const segs = expr.match(/[A-Za-z_][A-Za-z0-9_]*|"(?:[^"\\]|\\.)*"/g) ?? [];
  const names = segs.map((s) => (s.startsWith('"') ? (JSON.parse(s) as string) : s));
  if (names[0] === 'headers') return names.join('.');
  return names[0] === 'payload' && names.length > 1 ? names.slice(1).join('.') : null;
}

const q = (v: string): string => JSON.stringify(v);

/** `is` compares as text, so a numeric id typed as 2203306141 matches the number the sender sent. */
export function compileConditions(rows: readonly Condition[]): string {
  return rows
    .map(({ field, op, value }) => {
      const p = path(field);
      switch (op) {
        case 'is':
          return `$string(${p}) = ${q(value)}`;
        case 'is not':
          return `$not($string(${p}) = ${q(value)})`;
        case 'contains':
          return `$contains($string(${p}), ${q(value)})`;
        case 'exists':
          return `$exists(${p})`;
      }
    })
    .join(' and ');
}

/** Split on top-level ` and `, leaving any inside quotes or brackets alone. */
function conjuncts(expr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && expr.startsWith(' and ', i)) {
      out.push(expr.slice(from, i));
      from = i + 5;
      i += 4;
    }
  }
  out.push(expr.slice(from));
  return out;
}

const STR = '("(?:[^"\\\\]|\\\\.)*")';
const FORMS: ReadonlyArray<readonly [RegExp, ConditionOp, boolean]> = [
  [new RegExp(`^\\$string\\((.+)\\) = ${STR}$`), 'is', true],
  [new RegExp(`^\\$not\\(\\$string\\((.+)\\) = ${STR}\\)$`), 'is not', true],
  [new RegExp(`^\\$contains\\(\\$string\\((.+)\\), ${STR}\\)$`), 'contains', true],
  [/^\$exists\((.+)\)$/, 'exists', false],
  // Plain comparisons a person might have written by hand.
  [new RegExp(`^(.+?) = ${STR}$`), 'is', true],
  [new RegExp(`^(.+?) != ${STR}$`), 'is not', true],
];

/** The rows a filter says, or null when it says more than rows can. An empty filter is no rows. */
export function parseConditions(expr: string): Condition[] | null {
  if (expr.trim() === '') return [];
  const rows: Condition[] = [];
  for (const part of conjuncts(expr.trim())) {
    let row: Condition | null = null;
    for (const [re, op, hasValue] of FORMS) {
      const m = re.exec(part.trim());
      const field = m?.[1] ? fieldOf(m[1]) : null;
      if (m && field !== null) {
        row = { field, op, value: hasValue ? (JSON.parse(m[2] as string) as string) : '' };
        break;
      }
    }
    if (row === null) return null;
    rows.push(row);
  }
  return rows;
}
