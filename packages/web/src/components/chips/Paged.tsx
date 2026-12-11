import { useState, type JSX, type ReactNode } from 'react';

const PAGE = 50;

/** The first page of a long list, with a button for the next. */
export function Paged<T>({
  items,
  render,
}: {
  items: readonly T[];
  render: (item: T) => ReactNode;
}): JSX.Element {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      {items.slice(0, shown).map(render)}
      {items.length > shown ? (
        <button
          type="button"
          className="chip-popover-more"
          data-testid="popover-show-more"
          onClick={() => setShown(shown + PAGE)}
        >
          Show more ({items.length - shown})
        </button>
      ) : null}
    </>
  );
}
