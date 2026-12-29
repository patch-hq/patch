// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import type { JSX } from 'react';
import type { SensitiveCard as Card } from '@patch/wire';
import { CardTexts, sensitiveCardView, useAllShown, type PermissionAnswer } from '@patch/client';
import { CardDetails } from './CardDetails.js';
import { EndMark } from './EndMark.js';

export function SensitiveCard({
  card,
  keys = false,
  onAnswer,
}: {
  card: Card;
  /** Number the answers for the keyboard. */
  keys?: boolean;
  /** Absent once answered. */
  onAnswer?: ((answer: PermissionAnswer) => void) | undefined;
}): JSX.Element {
  const { title, details, answers } = sensitiveCardView(card);
  const { allShown, onText } = useAllShown();
  return (
    <div className="sensitive-card" data-testid="sensitive-card">
      <p className="sensitive-title" data-testid="sensitive-title">
        {title}
      </p>
      <CardTexts value={onText}>
        {details.length > 0 ? <CardDetails details={details} /> : <EndMark />}
      </CardTexts>
      {onAnswer ? (
        <div className="permission-buttons">
          {answers.map(({ answer, label }, i) => (
            <button
              key={answer}
              type="button"
              data-testid={`sensitive-${answer}`}
              disabled={!allShown && answer !== 'deny'}
              onClick={() => onAnswer(answer)}
            >
              {label}
              {keys ? <span className="kbd-hint">{i + 1}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
