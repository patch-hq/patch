import { useEffect, useRef } from 'react';

/** `refresh` once whenever `waiting` falls: a change of the person's has landed, so what the server holds has moved. */
export function useRefreshOnDrain(waiting: number, refresh: () => void): void {
  const before = useRef(waiting);
  useEffect(() => {
    if (waiting < before.current) refresh();
    before.current = waiting;
  }, [waiting, refresh]);
}
