/** As much of a markdown-it token as this needs. */
interface BlockToken {
  level: number;
  /** The source lines `[first, end)` a block covers; null on the token that closes it. */
  map: [number, number] | null;
}

/**
 * Where the last top-level block of `text` starts. Markdown is read a line at a time, so once a later line has
 * begun another block nothing appended can change the ones before it. A line still being written is left out: what
 * block it belongs to is only known at its end ("#" is a heading, "#5" is not).
 */
export function openBlockStart(text: string, parse: (source: string) => BlockToken[]): number {
  const complete = text.slice(0, text.lastIndexOf('\n') + 1);
  const last = parse(complete).findLast((t) => t.level === 0 && t.map !== null);
  let start = 0;
  for (let line = last?.map?.[0] ?? 0; line > 0; line--) start = text.indexOf('\n', start) + 1;
  return start;
}
