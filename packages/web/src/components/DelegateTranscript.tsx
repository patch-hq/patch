import { useEffect, useRef, type JSX } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { Markdown } from './Markdown.js';

interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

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
  const qc = useQueryClient();
  const queryKey = ['delegate-history', parentId, delegateId];
  const { data, isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: async () => {
      const held = qc.getQueryData<{ events: Array<Record<string, unknown>> }>(queryKey)?.events;
      const last = held?.length ? (held[held.length - 1] as { seq: number }).seq : undefined;
      try {
        const r =
          last === undefined
            ? await api.getDelegateHistory(parentId, delegateId)
            : await api.getDelegateHistory(parentId, delegateId, last + 1);
        return { events: [...(held ?? []), ...r.events] };
      } catch (err) {
        console.error('delegate transcript load failed', { parentId, delegateId }, err);
        throw err;
      }
    },
    retry: false,
    staleTime: Infinity,
  });
  const seen = useRef(activity);
  useEffect(() => {
    if (seen.current === activity) return;
    seen.current = activity;
    void refetch();
  }, [activity, refetch]);
  const events = (data?.events ?? []) as unknown as DelegateHistoryEvent[];

  return (
    <div className="delegate-transcript-stream" data-testid="delegate-transcript-stream">
      {isLoading ? <div className="delegate-transcript-loading">Loading…</div> : null}
      {error ? <div className="delegate-transcript-error">Couldn't load transcript.</div> : null}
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
