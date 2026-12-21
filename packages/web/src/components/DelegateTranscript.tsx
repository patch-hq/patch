import type { JSX } from 'react';
import { useDelegateHistory } from '@patch/client';
import { Markdown } from './Markdown.js';

/**
 * An agent's read-only transcript. It loads once on open and again whenever
 * `activity` changes (the host pushes the agent's status and last activity on
 * the running list), appending only the events after the last one held.
 */
export function DelegateTranscript({
  parentId,
  delegateId,
  activity,
}: {
  parentId: string;
  delegateId: string;
  activity?: string;
}): JSX.Element {
  const { events, loading, failed } = useDelegateHistory(parentId, delegateId, activity ?? '');

  return (
    <div className="delegate-transcript-stream" data-testid="delegate-transcript-stream">
      {loading && events.length === 0 ? (
        <div className="delegate-transcript-loading">Loading…</div>
      ) : null}
      {failed ? <div className="delegate-transcript-error">Couldn't load transcript.</div> : null}
      {events.map((e) => (
        <div key={e.seq} className={`msg msg-${e.role}`} data-testid="delegate-transcript-msg">
          <div className="content md">
            <Markdown content={e.content} />
          </div>
        </div>
      ))}
    </div>
  );
}
