// A form card's questions (spec/14 § Decision cards → Form): each with the control its kind takes. What is picked or
// typed is kept on the deck by card, so it survives stepping away and is what Send answers takes.

import type { JSX } from 'react';
import { formOf, useDeckStore } from '@patch/client';
import { QUESTION_YESNO, type DecisionQuestionView, type DecisionView } from '@patch/wire';
import { Select } from '../Select.js';

function Pills({
  options,
  answer,
  multi,
  onChange,
}: {
  options: readonly string[];
  answer: readonly string[];
  multi: boolean;
  onChange(answer: string[]): void;
}): JSX.Element {
  const press = (o: string): void => {
    const on = answer.includes(o);
    if (multi) onChange(on ? answer.filter((a) => a !== o) : [...answer, o]);
    else onChange(on ? [] : [o]);
  };
  return (
    <div className="dc-q-pills" role={multi ? 'group' : 'radiogroup'}>
      {options.map((o) => {
        const on = answer.includes(o);
        return (
          <button
            key={o}
            type="button"
            className={`dc-q-pill${on ? ' on' : ''}`}
            role={multi ? 'checkbox' : 'radio'}
            aria-checked={on}
            data-testid="form-pill"
            onClick={() => press(o)}
          >
            {o}
          </button>
        );
      })}
    </div>
  );
}

function Control({
  q,
  answer,
  onChange,
}: {
  q: DecisionQuestionView;
  answer: readonly string[];
  onChange(answer: string[]): void;
}): JSX.Element {
  const typed = answer[0] ?? '';
  switch (q.kind) {
    case 'yesno':
      return <Pills options={QUESTION_YESNO} answer={answer} multi={false} onChange={onChange} />;
    case 'choice':
      return q.multi ? (
        <Pills options={q.options ?? []} answer={answer} multi onChange={onChange} />
      ) : (
        <Select
          className={`dc-q-select${typed === '' ? ' empty' : ''}`}
          aria-label={q.question}
          data-testid="form-select"
          value={typed}
          onChange={(e) => onChange(e.target.value === '' ? [] : [e.target.value])}
        >
          <option value="">{q.optional ? 'Optional' : 'Choose'}</option>
          {(q.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      );
    case 'number':
      return (
        <input
          className="dc-q-input dc-q-number"
          inputMode="decimal"
          aria-label={q.question}
          data-testid="form-number"
          placeholder={q.optional ? 'Optional' : undefined}
          value={typed}
          onChange={(e) => onChange([e.target.value])}
        />
      );
    case 'text':
      return (
        <textarea
          className="dc-q-input"
          rows={1}
          aria-label={q.question}
          data-testid="form-text"
          placeholder={q.optional ? 'Optional' : undefined}
          value={typed}
          onChange={(e) => onChange([e.target.value])}
        />
      );
    default:
      return <p className="dc-error">This question needs a newer version of Patch.</p>;
  }
}

export function FormQuestions({
  chatId,
  card,
}: {
  chatId: string;
  card: DecisionView;
}): JSX.Element {
  const deck = useDeckStore((s) => s.decks[chatId]);
  const form = formOf(deck, card) ?? [];
  return (
    <div className="dc-form" data-testid="form-questions">
      {(card.questions ?? []).map((q, i) => (
        <fieldset key={i} className="dc-q" data-testid="form-question">
          <legend className="dc-q-text">{q.question}</legend>
          <Control
            q={q}
            answer={form[i] ?? []}
            onChange={(answer) => useDeckStore.getState().setFormAnswer(chatId, card.id, i, answer)}
          />
        </fieldset>
      ))}
    </div>
  );
}
