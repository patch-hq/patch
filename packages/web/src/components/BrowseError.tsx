import type { JSX } from 'react';
import { errorCopy } from '@patch/wire';
import { ApiError } from '../api/rest.js';
import { ErrorDetail } from './ErrorDetail.js';

/** The host is still reading the folder: the picker asks again until it answers. */
export const isStillOpening = (err: unknown): boolean =>
  err instanceof ApiError && err.code === 'still_opening';

/** A failed folder listing, said in a sentence with the code behind Details. */
export function BrowseError({ err, onRetry }: { err: unknown; onRetry(): void }): JSX.Element {
  const code = err instanceof ApiError ? err.code : '';
  const message =
    err instanceof ApiError
      ? ((err.body as { message?: string } | null)?.message ?? '')
      : ((err as Error).message ?? '');
  // The host's own sentence is already plain ("Still opening Documents…",
  // "macOS didn't allow Patch to open Documents…").
  if (code === 'still_opening') {
    return (
      <p className="folder-popup-empty muted" data-testid="folder-browser-waiting">
        {message}
      </p>
    );
  }
  const retry = (
    <button type="button" className="btn" data-testid="folder-browser-retry" onClick={onRetry}>
      Retry
    </button>
  );
  if (code === 'permission_denied') {
    return (
      <div className="error" data-testid="folder-browser-error">
        <p>{message}</p>
        {retry}
      </div>
    );
  }
  const human = errorCopy.fromCode({ code, message }, 'browse');
  return (
    <div className="error" data-testid="folder-browser-error">
      <p>{human.title.text}</p>
      <ErrorDetail detail={human.detail} testId="folder-browser-error-detail" />
      {retry}
    </div>
  );
}

// Newcomers browsing their home folder should not meet macOS's system
// "Library" or hidden dot-folders. Typing a path still reaches any of them.
export function isBrowsableFolder(e: { name: string }): boolean {
  return !e.name.startsWith('.') && e.name !== 'Library';
}
