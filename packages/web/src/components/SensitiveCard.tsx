// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import type { JSX } from 'react';
import type { SensitiveCard as Card } from '@patch/wire';
import {
  CardTexts,
  sensitiveCardView,
  useAllShown,
  useCheckStore,
  type PermissionAnswer,
} from '@patch/client';
import { useCannotApprove, wordsFor } from '../check/useCheck.js';
import { CardDetails } from './CardDetails.js';
import { EndMark } from './EndMark.js';

export function SensitiveCard({
  card,
  keys = false,
  requestId,
  onAnswer,
}: {
  card: Card;
  /** The request the card answers, whose device check this shows. */
  requestId: string;
  /** Number the answers for the keyboard. */
  keys?: boolean;
  /** Absent once answered. */
  onAnswer?: ((answer: PermissionAnswer) => void) | undefined;
}): JSX.Element {
  const { title, details, answers } = sensitiveCardView(card);
  const { allShown, onText } = useAllShown();
  const answering = useCheckStore((s) => s.answering[requestId]);
  const cannot = useCannotApprove();
  const busy = answering === 'checking' || answering === 'sent';
  const asking = useCheckStore((s) => s.join !== null);
  const stopped =
    cannot ??
    (busy || answering === undefined || (asking && answering === 'unknown-device')
      ? null
      : answering);
  const notice = useCheckStore((s) => s.notice);
  const note =
    typeof stopped === 'object' && stopped !== null
      ? stopped.refused
      : stopped
        ? wordsFor(stopped)
        : busy
          ? null
          : notice;
  const offered = cannot ? answers.filter((a) => a.answer === 'deny') : answers;
  return (
    <div className="sensitive-card" data-testid="sensitive-card">
      <p className="sensitive-title" data-testid="sensitive-title">
        {title}
      </p>
      <CardTexts value={onText}>
        {details.length > 0 ? <CardDetails details={details} /> : <EndMark />}
      </CardTexts>
      {onAnswer ? (
        <>
          {note ? (
            <p className="check-note" role="status" data-testid="check-note">
              {note}
            </p>
          ) : null}
          <div className="permission-buttons">
            {offered.map(({ answer, label }, i) => (
              <button
                key={answer}
                type="button"
                data-testid={`sensitive-${answer}`}
                disabled={answer !== 'deny' && (!allShown || busy)}
                onClick={() => onAnswer(answer)}
              >
                {label}
                {keys ? <span className="kbd-hint">{i + 1}</span> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
