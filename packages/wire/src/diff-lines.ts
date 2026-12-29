export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  text: string;
}

/** The lines of a text. A final newline ends the last line, it does not begin another. */
function linesOf(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** A line-level diff: what the two texts share at each end as context, and the rest as taken out then put in. */
export function unifiedLines(oldText: string, newText: string): DiffLine[] {
  const before = linesOf(oldText);
  const after = linesOf(newText);
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shortest - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const as = (kind: DiffLine['kind'], lines: string[]): DiffLine[] =>
    lines.map((text) => ({ kind, text }));
  return [
    ...as('context', before.slice(0, head)),
    ...as('del', before.slice(head, before.length - tail)),
    ...as('add', after.slice(head, after.length - tail)),
    ...as('context', before.slice(before.length - tail)),
  ];
}
