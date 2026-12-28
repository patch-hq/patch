// UnreadRecordings — the recordings the device holds that could not be read yet (spec/07 § Nothing said is lost).
// It draws what `useUnreadReads` says and owns nothing: a recording waiting for a host says so and carries on when
// one is there; a refused one says why in a plain sentence, with Retry and Discard.

import type { JSX } from 'react';
import { unreadLine, useUnreadReads } from '@patch/client';

export function UnreadRecordings(): JSX.Element | null {
  const reads = Object.values(useUnreadReads((s) => s.reads));
  if (reads.length === 0) return null;
  return (
    <div className="unread-recordings" data-testid="unread-recordings" role="status">
      {reads.map((r) => {
        return (
          <div
            key={r.id}
            className="ur-row"
            data-testid="unread-recording"
            data-state={r.state.kind}
          >
            <span className="ur-text">{unreadLine(r)}</span>
            {r.state.kind === 'refused' ? (
              <button type="button" className="btn btn-sm" onClick={() => r.retry()}>
                Retry
              </button>
            ) : null}
            <button type="button" className="btn btn-sm" onClick={() => r.discard()}>
              Discard
            </button>
          </div>
        );
      })}
    </div>
  );
}
