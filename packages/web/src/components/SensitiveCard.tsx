// What a person approves when an agent asks for a sensitive action (spec/10 § Callers): the title Patch wrote, the
// request's own values, and the answers. The values scroll on their own, so none of them can move the answers.

import type { JSX } from 'react';
import type { SensitiveCard as Card } from '@patch/wire';
import { sensitiveCardView, type PermissionAnswer } from '@patch/client';
import { ScrollBox } from './ScrollBox.js';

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
  return (
    <div className="sensitive-card" data-testid="sensitive-card">
      <p className="sensitive-title" data-testid="sensitive-title">
        {title}
      </p>
      {details.length > 0 ? (
        <ScrollBox className="sensitive-details" label="Details" testid="sensitive-details">
          <dl>
            {details.map((d, i) => (
              <div key={i} data-kind={d.kind}>
                <dt>{d.label}</dt>
                <dd>
                  {d.kind === 'quote' ? (
                    <ScrollBox className="sensitive-quote" label={d.label} testid="sensitive-quote">
                      {d.value}
                    </ScrollBox>
                  ) : (
                    d.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </ScrollBox>
      ) : null}
      {onAnswer ? (
        <div className="permission-buttons">
          {answers.map(({ answer, label }, i) => (
            <button
              key={answer}
              type="button"
              data-testid={`sensitive-${answer}`}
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
