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

const CHANGE_LABEL: Record<string, string> = {
  'chat.pin': 'Pin',
  'chat.rename': 'Rename',
  'chat.read': 'Mark read',
  'chat.snooze': 'Snooze',
  'chat.archive': 'Archive',
  'chat.delete': 'Delete',
  'chat.spawn': 'New chat',
  'job.create': 'New job',
  'job.patch': 'Job change',
  'pad.patch': 'Pad change',
  'view.mark': 'Answer',
  'view.send': 'Send',
};

/** Something that did not go: why, and, when the device still holds it, what a person can do about it. */
export function NotSentLine({
  lane,
  localId,
  what,
}: {
  lane: string;
  localId: string | undefined;
  what?: string;
}): JSX.Element {
  const view = useLaneChanges(lane).find((c) => c.entry.localId === localId);
  const reason = view?.reason;
  return (
    <div className="delivery-status failed" data-testid="delivery-failed">
      <span>
        {what ? `${what} · ` : ''}
        {reason ? `Not sent: ${reason}` : 'Not sent'}
      </span>
      {view?.detail ? (
        <details className="delivery-details" data-testid="delivery-details">
          <summary>Details</summary>
          {view.detail}
        </details>
      ) : null}
      {localId ? (
        <>
          <button
            type="button"
            className="delivery-retry"
            data-testid="delivery-retry"
            onClick={() => sendAgain(lane, localId)}
          >
            Send again
          </button>
          <button
            type="button"
            className="delivery-retry"
            data-testid="delivery-discard"
            onClick={() => discardChange(lane, localId)}
          >
            Discard
          </button>
        </>
      ) : null}
    </div>
  );
}

/** The changes of one lane (a chat, a job, a Pad, a view) that the server refused or that ran out of their hour. */
export function NotSentChanges({ lane }: { lane: string }): JSX.Element | null {
  const failed = useLaneChanges(lane).filter(
    (c) => c.entry.kind === 'change' && c.phase === 'notSent',
  );
  if (failed.length === 0) return null;
  return (
    <div className="not-sent-changes" data-testid="not-sent-changes">
      {failed.map((c) => (
        <NotSentLine
          key={c.entry.localId}
          lane={lane}
          localId={c.entry.localId}
          what={c.entry.kind === 'change' ? CHANGE_LABEL[c.entry.name] : undefined}
        />
      ))}
    </div>
  );
}
