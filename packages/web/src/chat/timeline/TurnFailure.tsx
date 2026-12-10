import type { JSX } from 'react';
import { providerLabelForModel, turnFailureView, type TurnFailure as Failure } from '@patch/wire';
import { useChatStore } from '../../stores/chatStore.js';

/**
 * The one display of a turn that did not finish. With `onRetry` or `onContinue`
 * it is the card the user acts on; without them it is the quiet line an earlier
 * attempt or an older turn keeps. What the provider said sits under Details.
 */
export function TurnFailure({
  chatId,
  failure,
  onRetry,
  onContinue,
}: {
  chatId: string;
  failure: Omit<Failure, 'seq'>;
  onRetry?: (() => void) | undefined;
  onContinue?: (() => void) | undefined;
}): JSX.Element {
  const agent = useChatStore((s) => providerLabelForModel(s.chats[chatId]?.model ?? null));
  const { headline, note, details } = turnFailureView(failure, agent);
  const active = onRetry !== undefined || onContinue !== undefined;
  return (
    <div className={`turn-failure${active ? '' : ' past'}`} data-testid="turn-failure">
      <div className="turn-failure-row">
        <span className="turn-failure-head" data-testid="turn-failure-head">
          {headline}
        </span>
        {onContinue ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-failure-continue"
            onClick={onContinue}
          >
            Continue
          </button>
        ) : null}
        {onRetry ? (
          <button
            type="button"
            className="delivery-retry"
            data-testid="turn-failure-retry"
            onClick={onRetry}
          >
            Retry
          </button>
        ) : null}
      </div>
      {note !== undefined && active ? <div className="turn-failure-note">{note}</div> : null}
      {details !== undefined ? (
        <details className="turn-failure-details" data-testid="turn-failure-details">
          <summary>Details</summary>
          <pre>{details}</pre>
        </details>
      ) : null}
    </div>
  );
}
