import type { JSX, ReactNode } from 'react';

/** The head of a webhook page: the crumb above, the title with its count on the right. */
export function PageHead({
  crumb,
  title,
  aside,
  children,
}: {
  crumb: string;
  title: ReactNode;
  /** Right-aligned beside the title: the requests today. */
  aside?: string | undefined;
  children?: ReactNode;
}): JSX.Element {
  return (
    <>
      <div className="wh-crumb">{crumb}</div>
      <div className="wh-title">
        {typeof title === 'string' ? <h1>{title}</h1> : title}
        {aside !== undefined ? (
          <span className="wh-today" data-testid="wh-today">
            {aside}
          </span>
        ) : null}
      </div>
      {children}
    </>
  );
}
