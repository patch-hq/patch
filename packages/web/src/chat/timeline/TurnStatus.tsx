import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import { classifyTurnFailure } from '../../lib/turnFailure.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { getActiveWs } from '../../api/ws.js';
import { presentFailure } from '../../lib/usage.js';
import type { ChatEventEntry } from '../../stores/chatStore.js';

/** The limit notice, as a bubble under the last message: which limit, how long, counting down. Extra usage and auto-resume are controls. */
/**
 * The turn is held because its host is in a dark wake (lid shut, waking
 * briefly for maintenance). Not an error: it runs as soon as the host is
 * fully awake, and the notice goes when it does.
 */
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

// The failed-turn line: "Turn failed." plus the reason in words, the retry
// button (withheld's label changes when an unchanged retry cannot work), and
// the host's original text behind a disclosure for diagnosis.
export function TurnFailedStatus({
  entry,
  onRetryTurn,
  onContinueTurn,
}: {
  entry: ChatEventEntry;
  onRetryTurn: ((entry: ChatEventEntry) => void) | undefined;
  onContinueTurn: (() => void) | undefined;
}): JSX.Element {
  const detail =
    entry.turnErrorMessage === undefined ? undefined : presentFailure(entry.turnErrorMessage);
  const summary = classifyTurnFailure(entry.turnErrorMessage);
  return (
    <div
      className="delivery-status failed turn-failed"
      data-testid="turn-failed"
      data-failure-kind={summary?.kind}
    >
      <div className="turn-failed-row">
        <span>Turn failed.</span>
        {onRetryTurn ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-retry"
            onClick={() => onRetryTurn(entry)}
          >
            {summary?.permanent ? 'Retry anyway' : 'Tap to retry'}
          </button>
        ) : null}
        {onContinueTurn && !summary?.permanent ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-failed-continue"
            onClick={() => onContinueTurn()}
          >
            Continue
          </button>
        ) : null}
      </div>
      {summary !== undefined && summary.kind !== 'unknown' ? (
        <div className="turn-failed-reason" data-testid="turn-failed-reason">
          {summary.headline}
        </div>
      ) : null}
      {detail !== undefined ? (
        <details className="turn-failed-detail" data-testid="turn-failed-detail">
          <summary>Details</summary>
          <pre>{detail}</pre>
        </details>
      ) : null}
    </div>
  );
}

/**
 * The top of a transcript whose older entries are still on the server (spec/05
 * § Loading): coming into view asks for the page before what is shown.
 */
export function LoadEarlier({ chatId }: { chatId: string }): JSX.Element | null {
  const more = useChatStore((s) => s.historyMore[chatId] === true);
  const loading = useChatStore((s) => s.historyLoadingEarlier[chatId] === true);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!more || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((e) => e.isIntersecting)) getActiveWs()?.loadEarlier(chatId);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [chatId, more]);
  if (!more) return null;
  return (
    <div className="load-earlier" data-testid="load-earlier" ref={ref}>
      {loading ? (
        'Loading earlier messages…'
      ) : (
        <button type="button" onClick={() => getActiveWs()?.loadEarlier(chatId)}>
          Load earlier messages
        </button>
      )}
    </div>
  );
}
