// A form card: several typed questions answered together (spec/09 § `patch_decide`).

import { describe, expect, it } from 'vitest';
import {
  ChatInputEvent,
  DecisionCardInput,
  decisionAnswer,
  formStarted,
  formatDecisionTurn,
  parseDecisionTurn,
  type DecisionView,
} from '../src/index.js';

const questions: NonNullable<DecisionView['questions']> = [
  { kind: 'yesno', question: 'Is this a new problem?' },
  { kind: 'choice', question: 'How long?', options: ['A week', 'A month'] },
  {
    kind: 'choice',
    question: 'Symptoms?',
    options: ['Itchy eyes', 'Sneezing', 'Rash'],
    multi: true,
  },
  { kind: 'number', question: 'How bad, 0 to 10?' },
  { kind: 'text', question: 'Anything else?' },
];

const form: DecisionView = {
  id: 'f1',
  kind: 'form',
  title: 'A few questions for the GP form',
  context: 'The surgery asks these.',
  questions,
  createdAt: 1,
};

const full = [['Yes'], ['A month'], ['Itchy eyes', 'Sneezing'], ['6'], ['']];

describe('a form card as the agent posts it', () => {
  it('needs questions, and only a form takes them', () => {
    expect(DecisionCardInput.safeParse({ kind: 'form', title: 'Q', questions }).success).toBe(true);
    expect(DecisionCardInput.safeParse({ kind: 'form', title: 'Q' }).success).toBe(false);
    expect(DecisionCardInput.safeParse({ kind: 'text', title: 'Q', questions }).success).toBe(
      false,
    );
  });

  it('refuses options on a question that is not a choice, and a choice without them', () => {
    const bad = (q: object): boolean =>
      DecisionCardInput.safeParse({ kind: 'form', title: 'Q', questions: [q] }).success;
    expect(bad({ kind: 'text', question: 'Name?', options: ['a', 'b'] })).toBe(false);
    expect(bad({ kind: 'choice', question: 'Pick?' })).toBe(false);
    expect(bad({ kind: 'choice', question: 'Pick?', options: ['a', 'a'] })).toBe(false);
  });
});

describe('answering a form', () => {
  it.each([0, 1, 2, 3, 4])('is ready with only question %i answered', (only) => {
    const given = [['Yes'], ['A month'], ['Rash'], ['6'], ['No']].map((a, i) =>
      i === only ? a : [],
    );
    expect(formStarted(given)).toBe(true);
    expect(decisionAnswer(form, { text: '', form: given })).toMatchObject({
      ok: true,
      answers: { decisionId: 'f1', form: given },
    });
  });

  it('is not ready with nothing answered', () => {
    const nothing = [[], [], [], [' '], ['']];
    expect(formStarted(nothing)).toBe(false);
    expect(decisionAnswer(form, { text: 'a note', form: nothing })).toEqual({
      ok: false,
      problem: 'answer at least one question',
    });
  });

  it('says which answer is wrong', () => {
    const words = [['Yes'], ['A week'], ['Rash'], ['lots'], []];
    expect(decisionAnswer(form, { text: '', form: words })).toEqual({
      ok: false,
      problem: 'type a number for “How bad, 0 to 10?”',
    });
    const two = [['Yes'], ['A week', 'A month'], ['Rash'], ['3'], []];
    expect(decisionAnswer(form, { text: '', form: two })).toMatchObject({ ok: false });
    expect(decisionAnswer(form, { text: 'a note' })).toMatchObject({ ok: false });
  });

  it('is not answered with picks, and no other card takes a form', () => {
    const yesno: DecisionView = { id: 'y', kind: 'yesno', title: 'Send?', createdAt: 1 };
    expect(decisionAnswer(yesno, { text: '', picks: ['Yes'], form: [['Yes']] })).toMatchObject({
      ok: false,
    });
  });

  it('travels on chat.input', () => {
    const event = {
      type: 'chat.input',
      chatId: 'c',
      localId: 'l',
      message: '',
      answers: { decisionId: 'f1', form: full },
    };
    expect(ChatInputEvent.safeParse(event).success).toBe(true);
  });
});

describe('the turn a form becomes', () => {
  it('lists each question with its answer, Not answered for a blank one, and reads back', () => {
    const turn = formatDecisionTurn(form, { action: 'answer', form: full, note: 'Thanks' });
    expect(turn).toBe(
      [
        '[Decision] A few questions for the GP form',
        'Context:',
        'The surgery asks these.',
        'Answers:',
        'Q: Is this a new problem?',
        'A: Yes',
        'Q: How long?',
        'A: A month',
        'Q: Symptoms?',
        'A: Itchy eyes, Sneezing',
        'Q: How bad, 0 to 10?',
        'A: 6',
        'Q: Anything else?',
        'A: Not answered',
        'Note: Thanks',
      ].join('\n'),
    );
    expect(parseDecisionTurn(turn)).toEqual({
      kind: 'decision',
      title: 'A few questions for the GP form',
      answer: null,
      draft: null,
      note: 'Thanks',
      form: [
        { question: 'Is this a new problem?', answer: 'Yes' },
        { question: 'How long?', answer: 'A month' },
        { question: 'Symptoms?', answer: 'Itchy eyes, Sneezing' },
        { question: 'How bad, 0 to 10?', answer: '6' },
        { question: 'Anything else?', answer: 'Not answered' },
      ],
    });
  });

  it('keeps a multi-line typed answer whole, and a note line in the context does not cut the answers', () => {
    const noted = { ...form, context: 'Read this.\nNote: the surgery is shut on Friday.' };
    const answers = [['No'], ['A week'], ['Rash'], ['2'], ['First line\nSecond line']];
    const read = parseDecisionTurn(formatDecisionTurn(noted, { action: 'answer', form: answers }));
    expect(read?.note).toBeNull();
    expect(read?.form?.at(-1)).toEqual({
      question: 'Anything else?',
      answer: 'First line\nSecond line',
    });
  });
});
