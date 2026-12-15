// An answer turn draws as a decision record, not a user bubble (spec/14 § Decision cards).
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { formatDecisionTurn, parseDecisionTurn } from '@patch/wire';
import { DecisionRecordCard } from '../chat/timeline/DecisionRecordCard.js';

afterEach(cleanup);

describe('DecisionRecordCard', () => {
  it('shows the title, answer, edited draft and note', () => {
    const turn = formatDecisionTurn(
      { kind: 'yesno', title: 'Send it?', draft: { label: 'Email', text: 'a' } },
      { action: 'answer', picks: ['Yes'], draft: 'b', note: 'go' },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} />);
    const rec = screen.getByTestId('decision-record');
    expect(rec.textContent).toContain('Decision');
    expect(rec.textContent).toContain('Send it?');
    expect(rec.textContent).toContain('Yes');
    expect(screen.getByTestId('decision-record-draft').textContent).toBe('b');
    expect(screen.getByTestId('decision-record-note').textContent).toBe('go');
  });

  it('labels an acknowledged answer card', () => {
    const turn = formatDecisionTurn(
      { kind: 'answer', title: 'Dates' },
      { action: 'answer', note: 'ok' },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} />);
    expect(screen.getByTestId('decision-record').getAttribute('data-kind')).toBe('answer');
  });
});
