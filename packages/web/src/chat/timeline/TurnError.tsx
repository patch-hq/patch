import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import { isTurnFailureCode } from '@patch/wire';
import type { ChatEventEntry } from '@patch/client';
import { CONNECT_PATH } from '../../components/ClaudeDisconnectedBanner.js';
import { TurnFailure } from './TurnFailure.js';

/** A failure in a transcript, where the missing reply is: the chat's own, or a side thread's. */
export function TurnError({
  chatId,
  entry,
  onRetry,
  onContinue,
}: {
  chatId: string;
  entry: ChatEventEntry;
  onRetry?: () => void;
  onContinue?: () => void;
}): JSX.Element {
  if (entry.errorCode !== undefined && isTurnFailureCode(entry.errorCode)) {
    return (
      <TurnFailure
        chatId={chatId}
        failure={entry.turnFailure ?? { code: entry.errorCode, message: entry.content ?? '' }}
        onRetry={onRetry}
        onContinue={onContinue}
      />
    );
  }
  return (
    <div className="turn-error" role="alert" data-testid="turn-error">
      <span className="turn-error-body">{entry.content}</span>
      {entry.errorCode === 'chatgpt_login_required' ? (
        <Link className="turn-error-action" to={CONNECT_PATH} data-testid="turn-error-sign-in">
          Sign in
        </Link>
      ) : entry.errorCode !== undefined ? (
        <code className="turn-error-code">{entry.errorCode}</code>
      ) : null}
    </div>
  );
}
