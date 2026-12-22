// A pad or view stamped into a transcript: optional thumbnail, icon and title,
// a line of meta, and an Open button that puts the resource beside the chat.

import type { JSX, ReactNode } from 'react';

export function ResourceCard({
  testId,
  icon,
  title,
  thumb,
  className,
  meta,
  error,
  onOpen,
}: {
  /** Ids the card; its error line and Open button are `<testId>-error` and `<testId>-open`. */
  testId: string;
  icon: ReactNode;
  title: string;
  thumb?: ReactNode;
  className?: string;
  /** Shown beneath the title once the resource has loaded; null while it has not. */
  meta: ReactNode;
  error: string | null;
  onOpen: () => void;
}): JSX.Element {
  return (
    <div className={`pads-card${className ? ` ${className}` : ''}`} data-testid={testId}>
      {thumb}
      <div className="pads-card-body">
        <div className="pads-card-title">
          {icon}
          <span>{title}</span>
        </div>
        <div className="pads-card-meta">
          {error !== null ? <span data-testid={`${testId}-error`}>{error}</span> : meta}
        </div>
      </div>
      <button
        type="button"
        className="chip chip-lg"
        data-testid={`${testId}-open`}
        disabled={error !== null}
        onClick={onOpen}
      >
        Open
      </button>
    </div>
  );
}
