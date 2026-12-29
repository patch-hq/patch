// The answers a card offers, by kind (spec/14 § Decision cards). Every button is one `data-answer`, so the keys press them by position.

import type { JSX, MouseEvent } from 'react';
import { Check, X } from 'lucide-react';
import { formOf, useDeckStore } from '@patch/client';
import {
  DECISION_NOTHING_TO_ADD,
  decisionLabels,
  formLeft,
  type DecisionAction,
  type DecisionView,
} from '@patch/wire';

export interface AnswerActions {
  /** Answer with the typed words and these picks (the card's own picks when omitted). */
  answer(picks?: readonly string[]): void;
  /** A request of its own that sends no words: Dismiss, a tick, Got it or Nothing to add with nothing typed. */
  settle(action: DecisionAction): void;
}

const KNOWN = ['yesno', 'choice', 'text', 'answer', 'todo', 'form'];
const NO_PICKS: readonly string[] = [];

/** A repeat of a click (a double click) is not a second answer: the card it landed on may be the next one. */
const once =
  (run: () => void) =>
  (e: MouseEvent): void => {
    if (e.detail <= 1) run();
  };

const Chord = ({ children }: { children: string | number }): JSX.Element => (
  <span className="btn-chord" aria-hidden="true">
    {children}
  </span>
);

export function DecisionAnswers({
  chatId,
  card,
  words,
  blocked,
  actions,
}: {
  chatId: string;
  card: DecisionView;
  /** The user has typed something: it goes with the answer, so a button that would replace it is off. */
  words: boolean;
  /** Why nothing can be answered now, shown above the answers. */
  blocked: string | null;
  actions: AnswerActions;
}): JSX.Element | null {
  const deck = useDeckStore((s) => s.decks[chatId]);
  const picks = deck?.picks[card.id] ?? NO_PICKS;
  if (card.kind === 'todo') return null;
  const multi = card.kind === 'choice' && card.multi === true;
  const off = blocked !== null;
  const toggle = (o: string): void =>
    useDeckStore
      .getState()
      .setPicks(chatId, card.id, picks.includes(o) ? picks.filter((p) => p !== o) : [...picks, o]);
  return (
    <div className="dc-foot" data-testid="decision-answers">
      {blocked ? (
        <p className="dc-error" role="alert" data-testid="decision-draft-empty">
          {blocked}
        </p>
      ) : null}
      {!KNOWN.includes(card.kind) ? (
        <p className="dc-error" role="alert">
          This card needs a newer version of Patch.
        </p>
      ) : card.kind === 'yesno' ? (
        <div className="dc-verdict">
          {decisionLabels(card).map((label, i) => (
            <button
              key={label}
              type="button"
              data-answer
              data-key={i + 1}
              className={i === 0 ? 'yes' : 'no'}
              data-testid={i === 0 ? 'decision-yes' : 'decision-no'}
              disabled={off}
              onClick={once(() => actions.answer([label]))}
            >
              {i === 0 ? <Check size={16} aria-hidden /> : <X size={16} aria-hidden />}
              {label}
              <Chord>{i + 1}</Chord>
            </button>
          ))}
        </div>
      ) : card.kind === 'choice' ? (
        <>
          <div className="dc-options" role={multi ? 'group' : undefined}>
            {(card.options ?? []).map((o, i) => {
              const on = picks.includes(o);
              return (
                <button
                  key={o}
                  type="button"
                  data-answer
                  data-key={i < 9 ? i + 1 : undefined}
                  className={`dc-option${multi ? ' multi' : ''}${on ? ' on' : ''}`}
                  data-testid="decision-option"
                  disabled={off}
                  {...(multi ? { role: 'checkbox', 'aria-checked': on } : {})}
                  onClick={once(() => (multi ? toggle(o) : actions.answer([o])))}
                >
                  {multi ? (
                    <span className="dc-tick" aria-hidden>
                      {on ? <Check size={12} /> : null}
                    </span>
                  ) : null}
                  {o}
                  {i < 9 ? <Chord>{i + 1}</Chord> : null}
                </button>
              );
            })}
          </div>
          {multi ? (
            <button
              type="button"
              data-answer
              className="dc-send"
              data-testid="decision-send"
              disabled={off || picks.length === 0}
              onClick={once(() => actions.answer())}
            >
              Send
            </button>
          ) : null}
        </>
      ) : card.kind === 'form' ? (
        <button
          type="button"
          data-answer
          className="dc-send"
          data-testid="decision-send"
          disabled={off || formLeft(card.questions ?? [], formOf(deck, card)) > 0}
          onClick={once(() => actions.answer())}
        >
          Send answers
        </button>
      ) : card.kind === 'text' ? (
        <button
          type="button"
          data-answer
          className="dc-skip"
          data-testid="decision-nothing"
          disabled={off || words}
          onClick={once(() => actions.settle({ action: 'answer', text: DECISION_NOTHING_TO_ADD }))}
        >
          {DECISION_NOTHING_TO_ADD}
        </button>
      ) : (
        <div className="dc-verdict">
          <button
            type="button"
            data-answer
            data-key="1"
            className="yes"
            data-testid="decision-got-it"
            disabled={off}
            onClick={once(() => (words ? actions.answer() : actions.settle({ action: 'answer' })))}
          >
            <Check size={16} aria-hidden />
            Got it
            <Chord>1</Chord>
          </button>
        </div>
      )}
    </div>
  );
}
