import type { JSX } from 'react';
import { highlightSegments, type ChatSearchRange } from '@patch/wire';

/** Text with its matched runs marked. */
export function Marked({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly ChatSearchRange[];
}): JSX.Element {
  return (
    <>
      {highlightSegments(text, ranges).map((seg, i) =>
        seg.marked ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
      )}
    </>
  );
}
