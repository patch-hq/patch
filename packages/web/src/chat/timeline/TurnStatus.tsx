import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { getActiveWs } from '../../api/ws.js';
import { useHistoryView } from '../useHistoryView.js';

/** The limit notice, as a bubble under the last message: which limit, how long, counting down. Extra usage and auto-resume are controls. */
/** The turn is held because its host is in a dark wake (lid shut, waking briefly for maintenance). */
export function WakeHoldBubble({
  row,
}: {
  row: import('../../stores/types.js').ChatRow;
}): JSX.Element | null {
  const host = usePresenceStore((st) =>
    (st.hosts[row.hostId]?.host?.hostName ?? row.hostId).trim(),
  );
  const since = row.waitingForWakeSince ?? null;
  if (since === null) return null;
  return (
    <div className="msg msg-system rate-limit-bubble" data-testid="wake-hold-bar">
      <div className="content">
        <p className="rate-limit-headline">
          Waiting for <strong>{host}</strong> to wake. This turn runs as soon as it does.
        </p>
      </div>
    </div>
  );
}

/** Invisible: while older entries remain on the server, coming near the viewport asks for the page before what is held. */
export function LoadEarlier({ chatId }: { chatId: string }): JSX.Element | null {
  const { hasOlder, loadingEarlier } = useHistoryView(chatId);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || loadingEarlier) return;
    const io = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) getActiveWs()?.loadEarlier(chatId);
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [chatId, hasOlder, loadingEarlier]);
  return hasOlder ? <div ref={ref} aria-hidden="true" data-testid="history-sentinel" /> : null;
}
