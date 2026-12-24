import { Clock } from 'lucide-react';
import type { JSX } from 'react';
import {
  discardChange,
  outbox,
  sendAgain,
  uploadingWords,
  useLaneChanges,
  type DeliveryState,
} from '@patch/client';
import { CloseIcon } from '../../components/icons.js';

/** The one line under a message this device has not finished sending: what it waits for, or why it is not sent. */
export function DeliveryLine({
  chatId,
  localId,
  state,
}: {
  chatId: string;
  localId: string;
  state: DeliveryState;
}): JSX.Element | null {
  if (state.upload && (state.phase === 'uploading' || state.phase === 'notSent')) {
    const { percent, failed } = state.upload;
    return failed ? (
      <div className="delivery-status failed" data-testid="upload-failed">
        <span data-testid="upload-status">Not uploaded</span>
        <button
          type="button"
          className="delivery-retry"
          data-testid="upload-retry"
          onClick={() => outbox.retry(chatId, localId)}
        >
          Retry
        </button>
        <button
          type="button"
          className="icon-btn upload-discard"
          data-testid="upload-discard"
          aria-label="discard message"
          title="Discard"
          onClick={() => outbox.discard(chatId, localId)}
        >
          <CloseIcon />
        </button>
      </div>
    ) : (
      <div className="delivery-status" data-testid="upload-status" role="status">
        {uploadingWords(percent)}
      </div>
    );
  }
  if (state.phase === 'notSent') {
    return <NotSentLine lane={chatId} localId={localId} text={state.line} detail={state.detail} />;
  }
  if (state.line === null || (state.phase !== 'waiting' && state.phase !== 'sending')) return null;
  return (
    <div className="delivery-status pending" data-testid="delivery-pending" aria-live="polite">
      {state.phase === 'waiting' ? (
        <span
          className="delivery-pending-icon"
          data-testid="delivery-pending-icon"
          data-icon="clock"
        >
          <Clock size={12} strokeWidth={2.5} aria-hidden />
        </span>
      ) : null}
      {state.line}
      {state.retryable ? (
        <button
          type="button"
          className="delivery-retry"
          data-testid="delivery-retry-now"
          onClick={() => sendAgain(chatId, localId)}
        >
          Retry
        </button>
      ) : null}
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
  text,
  detail,
}: {
  lane: string;
  localId: string | undefined;
  what?: string;
  text: string | null;
  detail: string | null;
}): JSX.Element {
  return (
    <div className="delivery-status failed" data-testid="delivery-failed">
      <span>
        {what ? `${what} · ` : ''}
        {text ?? 'Not sent'}
      </span>
      {detail ? (
        <details className="delivery-details" data-testid="delivery-details">
          <summary>Details</summary>
          {detail}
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
          text={c.line}
          detail={c.detail}
          what={c.entry.kind === 'change' ? CHANGE_LABEL[c.entry.name] : undefined}
        />
      ))}
    </div>
  );
}
