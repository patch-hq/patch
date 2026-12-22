// An answer turn draws as a decision record, not a user bubble (spec/14 § Decision cards).
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { formatDecisionTurn, formatTickTurn, parseDecisionTurn } from '@patch/wire';
import { DecisionRecordCard } from '../chat/timeline/DecisionRecordCard.js';

afterEach(cleanup);

describe('DecisionRecordCard', () => {
  it('shows the title, answer, edited draft and note', () => {
    const turn = formatDecisionTurn(
      { kind: 'yesno', title: 'Send it?', draft: { label: 'Email', text: 'a' } },
      { action: 'answer', picks: ['Yes'], draft: 'b', note: 'go' },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} />);
    const rec = screen.getByTestId('decision-record');
    expect(rec.textContent).toContain('Decision');
    expect(rec.textContent).toContain('Send it?');
    expect(rec.textContent).toContain('Yes');
    expect(screen.getByTestId('decision-record-draft').textContent).toBe('b');
    expect(screen.getByTestId('decision-record-note').textContent).toBe('go');
  });

  it('draws a tick as the item and what is left', () => {
    const turn = formatTickTurn('Things to do', 'Pay the label', 2);
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} />);
    const rec = screen.getByTestId('decision-record');
    expect(rec.getAttribute('data-kind')).toBe('ticked');
    expect(rec.textContent).toContain('Pay the label');
    expect(rec.textContent).toContain('2 left on: Things to do');
  });

  it('labels an acknowledged answer card', () => {
    const turn = formatDecisionTurn(
      { kind: 'answer', title: 'Dates' },
      { action: 'answer', note: 'ok' },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} />);
    expect(screen.getByTestId('decision-record').getAttribute('data-kind')).toBe('answer');
  });

  it('folds exactly what the agent received under the record, like a system line', () => {
    const turn = formatDecisionTurn(
      { kind: 'choice', title: 'Which?', options: ['A', 'B'], context: 'Why' },
      { action: 'answer', note: 'neither' },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} />);
    expect(screen.getByTestId('decision-record').textContent).toContain('None of these');
    const fold = screen.getByTestId('decision-record-sent');
    expect(fold.getAttribute('data-open')).toBe('false');
    expect(fold.textContent).toContain('What the agent received');
    fireEvent.click(screen.getByTestId('decision-record-sent-summary'));
    expect(screen.getByTestId('decision-record-sent').textContent).toContain('Options: A | B');
  });

  it('marks a queued answer, with no edit or cancel', () => {
    const turn = formatDecisionTurn({ kind: 'text', title: 'Q' }, { action: 'answer', text: 'x' });
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} queued />);
    expect(screen.getByTestId('decision-record-queued').textContent).toBe('Queued');
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual([
      'What the agent received',
    ]);
  });
});
