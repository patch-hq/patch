// The word diff the Prompts editors show for "Compare with default", shared by web and mobile.

export interface DiffPart {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

const isSpace = (text: string): boolean => /^\s+$/.test(text);

/**
 * A word diff of `from` against `to`: what was removed and what was added, with whitespace kept.
 * Changed words separated only by whitespace read as one passage: the old words, then the new
 * ones, rather than alternating word by word, which runs them together into nonsense.
 */
export function wordDiff(from: string, to: string): DiffPart[] {
  const a = from.match(/\s+|[^\s]+/g) ?? [];
  const b = to.match(/\s+|[^\s]+/g) ?? [];
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const raw: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ kind: 'same', text: a[i]! });
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      raw.push({ kind: 'removed', text: a[i]! });
      i += 1;
    } else {
      raw.push({ kind: 'added', text: b[j]! });
      j += 1;
    }
  }
  while (i < n) raw.push({ kind: 'removed', text: a[i++]! });
  while (j < m) raw.push({ kind: 'added', text: b[j++]! });

  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string): void => {
    if (text === '') return;
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let removed = '';
  let added = '';
  const flush = (): void => {
    push('removed', removed);
    push('added', added);
    removed = '';
    added = '';
  };
  for (let k = 0; k < raw.length; k += 1) {
    const part = raw[k]!;
    if (part.kind === 'removed') removed += part.text;
    else if (part.kind === 'added') added += part.text;
    else if (
      isSpace(part.text) &&
      (removed !== '' || added !== '') &&
      raw[k + 1] !== undefined &&
      raw[k + 1]!.kind !== 'same'
    ) {
      // A space between two changes belongs to both sides of the passage.
      removed += part.text;
      added += part.text;
    } else {
      flush();
      push('same', part.text);
    }
  }
  flush();
  return parts;
}
