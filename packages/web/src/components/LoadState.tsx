import type { JSX } from 'react';
import { LOAD_WAITING_WORDS, type LoadView } from '@patch/client';

/** What a screen with nothing to show says while it waits (spec/12 § Loading). */
export function LoadState({
  view,
  failed,
  away = null,
  onRetry,
}: {
  view: LoadView;
  /** What a refusal says: an `errorCopy.title`, or the words of one read. */
  failed: { text: string };
  /** A Files host that is away, in words (`useHostAway`): said in place of loading and of the refusal it caused. */
  away?: string | null;
  onRetry(): void;
}): JSX.Element | null {
  if (view === 'shown') return null;
  if (view === 'waiting') {
    return (
      <p className="empty" data-testid="load-waiting">
        {LOAD_WAITING_WORDS}
      </p>
    );
  }
  if (away !== null) {
    return (
      <div className="load-state" role="status" data-testid="load-away">
        {away}
        <button type="button" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }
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
