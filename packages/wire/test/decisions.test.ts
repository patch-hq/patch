import { describe, expect, it } from 'vitest';
import {
  DecisionCardInput,
  DecisionCardsInput,
  decisionAnswerProblem,
  decisionNoticeText,
  decisionSendsTurn,
  formatDecisionTurn,
  parseDecisionTurn,
  ChatStateEvent,
  ChatDecisionRequestEvent,
} from '../src/index.js';

describe('DecisionCardInput', () => {
  it('accepts each kind with its own fields', () => {
    expect(
      DecisionCardInput.safeParse({ kind: 'yesno', title: 'Merge?', labels: ['Approve', 'Reject'] })
        .success,
    ).toBe(true);
    expect(
      DecisionCardInput.safeParse({
        kind: 'choice',
        title: 'Which?',
        options: ['A', 'B'],
        multi: true,
      }).success,
    ).toBe(true);
    expect(DecisionCardInput.safeParse({ kind: 'text', title: 'Name?' }).success).toBe(true);
    expect(
      DecisionCardInput.safeParse({
        kind: 'answer',
        title: 'Done',
        refs: [{ label: 'PR', url: 'https://x.test/1' }],
      }).success,
    ).toBe(true);
  });

  it('refuses kind-specific fields on the wrong kind', () => {
    expect(
      DecisionCardInput.safeParse({ kind: 'yesno', title: 'x', options: ['a', 'b'] }).success,
    ).toBe(false);
    expect(DecisionCardInput.safeParse({ kind: 'choice', title: 'x' }).success).toBe(false);
    expect(
      DecisionCardInput.safeParse({ kind: 'text', title: 'x', labels: ['a', 'b'] }).success,
    ).toBe(false);
    expect(DecisionCardInput.safeParse({ kind: 'answer', title: 'x', multi: true }).success).toBe(
      false,
    );
    expect(
      DecisionCardInput.safeParse({ kind: 'choice', title: 'x', options: ['a', 'a'] }).success,
    ).toBe(false);
  });

  it('enforces limits', () => {
    expect(DecisionCardInput.safeParse({ kind: 'text', title: 'x'.repeat(121) }).success).toBe(
      false,
    );
    expect(
      DecisionCardInput.safeParse({ kind: 'choice', title: 'x', options: ['a'] }).success,
    ).toBe(false);
    expect(
      DecisionCardInput.safeParse({ kind: 'text', title: 'x', images: Array(7).fill('a.png') })
        .success,
    ).toBe(false);
    expect(DecisionCardsInput.safeParse([]).success).toBe(false);
    expect(DecisionCardsInput.safeParse(Array(11).fill({ kind: 'text', title: 'x' })).success).toBe(
      false,
    );
  });

  it('needs exactly one target per ref', () => {
    expect(
      DecisionCardInput.safeParse({ kind: 'text', title: 'x', refs: [{ label: 'a' }] }).success,
    ).toBe(false);
    expect(
      DecisionCardInput.safeParse({
        kind: 'text',
        title: 'x',
        refs: [{ label: 'a', path: 'a.md', pad: 'p' }],
      }).success,
    ).toBe(false);
  });
});

describe('decisionAnswerProblem', () => {
  const yesno = { kind: 'yesno' as const, labels: ['Send', "Don't send"] as [string, string] };
  const choice = { kind: 'choice' as const, options: ['A', 'B', 'C'] };
  it('checks each kind', () => {
    expect(decisionAnswerProblem(yesno, { action: 'answer', picks: ['Send'] })).toBeNull();
    expect(decisionAnswerProblem(yesno, { action: 'answer', picks: ['Yes'] })).not.toBeNull();
    expect(
      decisionAnswerProblem({ kind: 'yesno' }, { action: 'answer', picks: ['No'] }),
    ).toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'answer', picks: ['A'] })).toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'answer', picks: ['A', 'B'] })).not.toBeNull();
    expect(
      decisionAnswerProblem({ ...choice, multi: true }, { action: 'answer', picks: ['A', 'B'] }),
    ).toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'answer', picks: ['Z'] })).not.toBeNull();
    expect(
      decisionAnswerProblem({ kind: 'text' }, { action: 'answer', text: '  ' }),
    ).not.toBeNull();
    expect(
      decisionAnswerProblem({ kind: 'answer' }, { action: 'answer', note: 'thanks' }),
    ).toBeNull();
    expect(
      decisionAnswerProblem({ kind: 'answer' }, { action: 'answer', picks: ['x'] }),
    ).not.toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'dismiss' })).toBeNull();
  });

  it('sends a turn except for dismissals and bare acknowledgements', () => {
    expect(decisionSendsTurn({ kind: 'answer' }, { action: 'answer' })).toBe(false);
    expect(decisionSendsTurn({ kind: 'answer' }, { action: 'answer', note: 'ok but' })).toBe(true);
    expect(decisionSendsTurn({ kind: 'yesno' }, { action: 'dismiss' })).toBe(false);
    expect(decisionSendsTurn({ kind: 'yesno' }, { action: 'answer', picks: ['Yes'] })).toBe(true);
  });
});

describe('answer turns', () => {
  it('round-trips a decision with an edited draft and a note', () => {
    const card = {
      kind: 'yesno' as const,
      title: 'Send this to Mum?',
      draft: { label: 'WhatsApp to Mum', text: 'Hi Mum' },
    };
    const text = formatDecisionTurn(card, {
      action: 'answer',
      picks: ['Send'],
      draft: 'Hi Mum x\nsecond line',
      note: 'Drop the fan question',
    });
    expect(text).toBe(
      '[Decision] Send this to Mum?\nAnswer: Send\nDraft (edited):\nHi Mum x\nsecond line\nNote: Drop the fan question',
    );
    expect(parseDecisionTurn(text)).toEqual({
      kind: 'decision',
      title: 'Send this to Mum?',
      answer: 'Send',
      draft: 'Hi Mum x\nsecond line',
      note: 'Drop the fan question',
    });
  });

  it('leaves an unchanged draft out', () => {
    const card = { kind: 'yesno' as const, title: 'T', draft: { label: 'L', text: 'same' } };
    expect(formatDecisionTurn(card, { action: 'answer', picks: ['Yes'], draft: 'same' })).toBe(
      '[Decision] T\nAnswer: Yes',
    );
  });

  it('keeps a multi-line typed answer whole', () => {
    const text = formatDecisionTurn(
      { kind: 'text', title: 'Name?' },
      { action: 'answer', text: 'one\ntwo' },
    );
    expect(parseDecisionTurn(text)).toMatchObject({ answer: 'one\ntwo', note: null });
  });

  it('formats several picks and an answer reply', () => {
    expect(
      formatDecisionTurn(
        { kind: 'choice', title: 'Teams?' },
        { action: 'answer', picks: ['A', 'C'] },
      ),
    ).toBe('[Decision] Teams?\nAnswer: A, C');
    const reply = formatDecisionTurn(
      { kind: 'answer', title: 'Live' },
      { action: 'answer', note: 'great' },
    );
    expect(reply).toBe('[Answer] Live\nReply: great');
    expect(parseDecisionTurn(reply)).toEqual({
      kind: 'answer',
      title: 'Live',
      answer: null,
      draft: null,
      note: 'great',
    });
  });

  it('ignores ordinary messages', () => {
    expect(parseDecisionTurn('hello')).toBeNull();
    expect(parseDecisionTurn('[Decision] no newline')).toBeNull();
  });

  it('words notices', () => {
    expect(decisionNoticeText('dismissed', 'T')).toBe('Dismissed: T');
  });
});

describe('wire events', () => {
  it('carries decisions on chat.state and reads an unknown kind', () => {
    const base = ChatStateEvent.safeParse({
      type: 'chat.state',
      chatId: 'c',
      status: 'active',
      lastUpdated: 0,
      decisions: [{ id: 'd1', kind: 'poll', title: 'Future kind', createdAt: 1 }],
    });
    // The rest of chat.state's required fields may differ; the decisions field itself must parse.
    if (!base.success) {
      expect(base.error.issues.some((i) => i.path[0] === 'decisions')).toBe(false);
    }
  });

  it('parses a decision request', () => {
    expect(
      ChatDecisionRequestEvent.safeParse({
        type: 'chat.decision_request',
        chatId: 'c',
        decisionId: 'd',
        action: 'answer',
        picks: ['Yes'],
      }).success,
    ).toBe(true);
    expect(
      ChatDecisionRequestEvent.safeParse({
        type: 'chat.decision_request',
        chatId: 'c',
        decisionId: 'd',
        action: 'maybe',
      }).success,
    ).toBe(false);
  });
});
