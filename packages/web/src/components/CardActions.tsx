import type { JSX, ReactNode } from 'react';

/** The row of buttons under a card: `btn btn-lg`, one `btn-primary` for the action to take. */
export function CardActions({
  end = false,
  children,
}: {
  /** Right-align the row, for a card whose body sits above it. */
  end?: boolean;
  children: ReactNode;
}): JSX.Element {
  return <div className={`card-actions${end ? ' end' : ''}`}>{children}</div>;
}
