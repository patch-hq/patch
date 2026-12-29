// An answer turn draws as a decision record, not a user bubble (spec/14 § Decision cards).
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { formatDecisionTurn, formatTickTurn, parseDecisionTurn } from '@patch/wire';
import { useChatStore } from '@patch/client';
import { DecisionRecordCard } from '../chat/timeline/DecisionRecordCard.js';
import { MessageEntry } from '../chat/timeline/MessageEntry.js';

afterEach(cleanup);

describe('an answer the host has not settled', () => {
  /** The answer as this device sent it, then refused by the chat, with `cards` open. */
  const drawRefused = (cards: unknown[], words: string, files: unknown[] = []) => {
    useChatStore.setState({
      chats: { c1: { chatId: 'c1', decisions: cards } as never },
      timelines: {},
    });
    const chats = useChatStore.getState();
    chats.show('c1');
    chats.addLocalMessage('c1', words, 'l1', files as never, {
      answers: { decisionId: 'a', picks: ['Yes'] },
    });
    const error = { code: 'decision_not_open', message: 'That decision is already answered' };
    chats.applyEvents([
      { type: 'chat.error', chatId: 'c1', rejectedLocalId: 'l1', error } as never,
    ]);
    const entry = useChatStore.getState().timelines['c1']!.find((e) => e.localId === 'l1')!;
    render(<MessageEntry chatId="c1" entry={entry} />);
  };

  it('is drawn from its card with nothing typed, with its files and that it did not go', () => {
    drawRefused([{ id: 'a', kind: 'yesno', title: 'Ship it?', createdAt: 1 }], '', [
      { id: 'f', name: 'plan.pdf', mimeType: 'application/pdf', kind: 'file' },
    ]);
    expect(screen.getByTestId('decision-record').textContent).toContain('Ship it?');
    expect(screen.getByTestId('decision-record').textContent).toContain('Yes');
    expect(screen.getByText('plan.pdf')).toBeTruthy();
    expect(screen.getByTestId('delivery-failed').textContent).toContain('Not sent');
  });

  it('says what was picked when its card has gone', () => {
    drawRefused([], 'soon');
    expect(screen.queryByTestId('decision-record')).toBeNull();
    expect(screen.getByText('Yes')).toBeTruthy();
    expect(screen.getByText('soon')).toBeTruthy();
    expect(screen.getByTestId('delivery-failed')).toBeTruthy();
  });
});

describe('DecisionRecordCard', () => {
  it("lists a form card's questions with their answers, and Skipped for a blank one", () => {
    const turn = formatDecisionTurn(
      {
        kind: 'form',
        title: 'GP form',
        questions: [
          { kind: 'yesno', question: 'New problem?' },
          { kind: 'text', question: 'Anything else?', optional: true },
        ],
      },
      { action: 'answer', form: [['Yes'], []] },
    );
    render(<DecisionRecordCard record={parseDecisionTurn(turn)!} sent={turn} />);
    expect(screen.getByTestId('decision-record').textContent).toContain('Answers');
    const rows = screen.getByTestId('decision-record-form').querySelectorAll('.r-form-row');
    expect(
      [...rows].map((r) => [
        r.querySelector('dt')!.textContent,
        r.querySelector('dd')!.textContent,
      ]),
    ).toEqual([
      ['New problem?', 'Yes'],
      ['Anything else?', 'Skipped'],
    ]);
  });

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
