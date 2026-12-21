import { Clock } from 'lucide-react';
import type { JSX } from 'react';
import { WAITING_BUBBLE_TEXT } from '@patch/wire';
import { discardChange, sendAgain, useLaneChanges, useLinkDown } from '@patch/client';

/** A turn the device holds: going out now, or waiting for the link, or for a host that is away. */
export function PendingLine({ hostOnline }: { hostOnline: boolean }): JSX.Element {
  const linkDown = useLinkDown();
  return (
    <div
      className="delivery-status pending"
      data-testid="delivery-pending"
      data-waiting={linkDown || !hostOnline ? 'true' : undefined}
      aria-live="polite"
    >
      <span className="delivery-pending-icon" data-testid="delivery-pending-icon" data-icon="clock">
        <Clock size={12} strokeWidth={2.5} aria-hidden />
      </span>
      {linkDown ? "Sends when you're back online" : hostOnline ? 'Sending…' : WAITING_BUBBLE_TEXT}
    </div>
  );
}

/** A turn that did not go: why, and, when the device still holds it, what a person can do about it. */
export function NotSentLine({
  chatId,
  localId,
}: {
  chatId: string;
  localId: string | undefined;
}): JSX.Element {
  const reason = useLaneChanges(chatId).find((c) => c.entry.localId === localId)?.reason;
  return (
    <div className="delivery-status failed" data-testid="delivery-failed">
      <span>{reason ? `Not sent. ${reason}` : 'Not sent'}</span>
      {localId ? (
        <>
          <button
            type="button"
            className="delivery-retry"
            data-testid="delivery-retry"
            onClick={() => sendAgain(chatId, localId)}
          >
            Send again
          </button>
          <button
            type="button"
            className="delivery-retry"
            data-testid="delivery-discard"
            onClick={() => discardChange(chatId, localId)}
          >
            Discard
          </button>
        </>
      ) : null}
    </div>
  );
}
