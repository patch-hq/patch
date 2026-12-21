import { useEffect, useRef, useState } from 'react';
import { api } from '../rest/endpoints/index.js';

export interface DelegateHistoryEvent {
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * A subagent's read-only transcript, read through its parent. It loads on open and again whenever
 * `version` changes (the host pushes the agent's status and last activity on the running list),
 * each time fetching only the events after the last one held. A change of version while a read
 * is in flight abandons that read and starts the next from what is held, so no change is missed.
 */
export function useDelegateHistory(
  parentId: string,
  delegateId: string,
  version: string,
): { events: DelegateHistoryEvent[]; loading: boolean; failed: boolean } {
  const held = useRef<DelegateHistoryEvent[]>([]);
  const [events, setEvents] = useState<DelegateHistoryEvent[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    held.current = [];
    setEvents([]);
  }, [parentId, delegateId]);
  useEffect(() => {
    let abandoned = false;
    const last = held.current.at(-1)?.seq;
    setLoading(true);
    api
      .getDelegateHistory(parentId, delegateId, ...(last === undefined ? [] : [last + 1]))
      .then((r) => {
        if (abandoned) return;
        held.current = [...held.current, ...(r.events as unknown as DelegateHistoryEvent[])];
        setEvents(held.current);
        setFailed(false);
      })
      .catch((err: unknown) => {
        console.error('delegate transcript load failed', { parentId, delegateId }, err);
        if (!abandoned) setFailed(true);
      })
      .finally(() => {
        if (!abandoned) setLoading(false);
      });
    return () => {
      abandoned = true;
    };
  }, [parentId, delegateId, version]);
  return { events, loading, failed };
}
