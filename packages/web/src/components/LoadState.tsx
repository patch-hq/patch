import type { JSX } from 'react';
import type { ErrorTitle } from '@patch/wire';
import type { LoadView } from '@patch/client';

/** What a screen with nothing to show says while it waits (spec/12 § Loading). */
export function LoadState({
  view,
  failed,
  onRetry,
}: {
  view: Exclude<LoadView, 'shown'>;
  failed: ErrorTitle;
  onRetry(): void;
}): JSX.Element {
  if (view === 'loading') {
    return (
      <p className="empty" data-testid="load-loading">
        Loading…
      </p>
    );
  }
  return (
    <div className="load-state" role="status" data-testid={`load-${view}`}>
      {view === 'slow' ? 'Still loading' : failed.text}
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
