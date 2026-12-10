import type { JSX } from 'react';

/** Placeholder: the list agent replaces this with the sequence's steps. */
export function SequenceTab({ head }: { head: string }): JSX.Element {
  return (
    <div data-testid="job-sequence-tab" data-head={head}>
      Sequence
    </div>
  );
}
