import { describe, expect, it } from 'vitest';
import {
  DecisionCardInput,
  DecisionCardsInput,
  decisionAnswerProblem,
  decisionNoticeText,
  decisionSendsTurn,
  formatDecisionTurn,
  formatTodoReplyTurn,
  formatTickTurn,
  parseDecisionTurn,
  ChatStateEvent,
  ChatDecisionRequestEvent,
  DecisionView,
  FEATURE_OFFERS,
  FEATURE_OFFER_KEYS,
  OFFER_LABELS,
  offerAccepted,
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

  it('takes only http and https ref links', () => {
    const card = (url: string) =>
      DecisionCardInput.safeParse({ kind: 'text', title: 'x', refs: [{ label: 'a', url }] })
        .success;
    expect(card('https://x.test')).toBe(true);
    expect(card('javascript:alert(1)')).toBe(false);
    expect(card('file:///etc/passwd')).toBe(false);
  });

  it('keeps a title to one line', () => {
    expect(DecisionCardInput.safeParse({ kind: 'text', title: 'a\nb' }).success).toBe(false);
  });
});

describe('note-only answers', () => {
  it('a note alone answers a yes/no or choice card, and reads as none of these', () => {
    const yesno = { kind: 'yesno' as const, title: 'Merge?' };
    const choice = { kind: 'choice' as const, title: 'Which?', options: ['A', 'B'] };
    expect(decisionAnswerProblem(yesno, { action: 'answer', note: 'neither' })).toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'answer', note: 'neither' })).toBeNull();
    expect(decisionAnswerProblem(choice, { action: 'answer', note: '  ' })).not.toBeNull();
    expect(
      decisionAnswerProblem({ ...choice, multi: true }, { action: 'answer', note: 'none' }),
    ).toBeNull();
    const text = formatDecisionTurn(choice, { action: 'answer', note: 'neither' });
    expect(text).toBe('[Decision] Which?\nOptions: A | B\nAnswer: None of these\nNote: neither');
    expect(parseDecisionTurn(text)).toMatchObject({ answer: 'None of these', note: 'neither' });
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
      '[Decision] Send this to Mum?\nDraft (edited) - WhatsApp to Mum:\nHi Mum x\nsecond line\nAnswer: Send\nNote: Drop the fan question',
    );
    expect(parseDecisionTurn(text)).toEqual({
      kind: 'decision',
      title: 'Send this to Mum?',
      answer: 'Send',
      draft: 'Hi Mum x\nsecond line',
      note: 'Drop the fan question',
    });
  });

  it('restates the context, the options and an unchanged draft as written', () => {
    const card = {
      kind: 'yesno' as const,
      title: 'T',
      context: 'Why it matters',
      draft: { label: 'L', text: 'same' },
    };
    const text = formatDecisionTurn(card, { action: 'answer', picks: ['Yes'], draft: 'same' });
    expect(text).toBe(
      '[Decision] T\nContext:\nWhy it matters\nDraft (as written) - L:\nsame\nAnswer: Yes',
    );
    expect(parseDecisionTurn(text)).toMatchObject({ answer: 'Yes', draft: 'same', note: null });
    expect(
      formatDecisionTurn(
        { kind: 'choice', title: 'C', options: ['A', 'B'] },
        { action: 'answer', picks: ['B'] },
      ),
    ).toBe('[Decision] C\nOptions: A | B\nAnswer: B');
  });

  it('still reads a turn in the older layout, with the edited draft after the answer', () => {
    expect(parseDecisionTurn('[Decision] T\nAnswer: Yes\nDraft (edited):\nnew\nNote: n')).toEqual({
      kind: 'decision',
      title: 'T',
      answer: 'Yes',
      draft: 'new',
      note: 'n',
    });
  });

  it('reads the answer past an answer line in the context', () => {
    const text = formatDecisionTurn(
      { kind: 'text', title: 'Q', context: 'Answer: from the agent' },
      { action: 'answer', text: 'mine' },
    );
    expect(parseDecisionTurn(text)).toMatchObject({ answer: 'mine' });
  });

  it('keeps a multi-line typed answer whole', () => {
    const text = formatDecisionTurn(
      { kind: 'text', title: 'Name?' },
      { action: 'answer', text: 'one\ntwo' },
    );
    expect(parseDecisionTurn(text)).toMatchObject({ answer: 'one\ntwo', note: null });
  });

  it('a reply on a to-do card reads back as the reply, and one from before the reminder still does', () => {
    const reply = formatTodoReplyTurn(
      { title: 'Check the meter', context: 'Reading by Friday' },
      ' why does it matter? ',
    );
    expect(reply).toBe(
      '[Answer] Check the meter\nContext:\nReading by Friday\nReply: why does it matter?',
    );
    expect(
      parseDecisionTurn(
        '[Answer] Check the meter\nContext:\nReading by Friday\nStill open: card d1, 1 item left. If this reply settles it, withdraw the card with patch_decisions.\nReply: why does it matter?',
      ),
    ).toEqual(parseDecisionTurn(reply));
    expect(parseDecisionTurn(reply)).toEqual({
      kind: 'answer',
      title: 'Check the meter',
      answer: null,
      draft: null,
      note: 'why does it matter?',
    });
  });

  it('formats several picks and an answer reply', () => {
    expect(
      formatDecisionTurn(
        { kind: 'choice', title: 'Teams?' },
        { action: 'answer', picks: ['A', 'C'] },
      ),
    ).toBe('[Decision] Teams?\nAnswer: A, C');
    const reply = formatDecisionTurn(
      { kind: 'answer', title: 'Live', context: 'All green' },
      { action: 'answer', note: 'great' },
    );
    expect(reply).toBe('[Answer] Live\nContext:\nAll green\nReply: great');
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

describe('feature offers (spec/09 § Offering a feature that is off)', () => {
  const card = { offer: 'agentCalls', labels: OFFER_LABELS } as const;

  it('Turn on accepts the offer; Not now, a dismissal or a plain card do not', () => {
    expect(offerAccepted(card, { action: 'answer', picks: ['Turn on'] })).toBe(true);
    expect(offerAccepted(card, { action: 'answer', picks: ['Not now'] })).toBe(false);
    expect(offerAccepted(card, { action: 'dismiss' })).toBe(false);
    expect(offerAccepted({ labels: OFFER_LABELS }, { action: 'answer', picks: ['Turn on'] })).toBe(
      false,
    );
  });

  it('every offer names an account setting and a question', () => {
    for (const key of FEATURE_OFFER_KEYS) {
      expect(FEATURE_OFFERS[key].setting).toBeTruthy();
      expect(FEATURE_OFFERS[key].title).toMatch(/\?$/);
    }
  });

  it('a card carries its offer, and one without it is still a card', () => {
    const base = { id: 'd1', kind: 'yesno', title: 'Let agents call you?', createdAt: 1 };
    expect(DecisionView.parse({ ...base, offer: 'agentCalls' }).offer).toBe('agentCalls');
    expect(DecisionView.parse(base).offer).toBeUndefined();
  });
});

describe('a todo card', () => {
  const items = [
    { id: 'a', text: 'Pay the label', done: true },
    { id: 'b', text: 'Post the parcel', done: false },
  ];

  it('needs items, and only a todo card takes them', () => {
    expect(DecisionCardInput.safeParse({ kind: 'todo', title: 'Do', items: ['a'] }).success).toBe(
      true,
    );
    expect(DecisionCardInput.safeParse({ kind: 'todo', title: 'Do' }).success).toBe(false);
    expect(DecisionCardInput.safeParse({ kind: 'text', title: 'Do', items: ['a'] }).success).toBe(
      false,
    );
    expect(DecisionCardInput.safeParse({ kind: 'todo', title: 'Do', items: [] }).success).toBe(
      false,
    );
  });

  it('is answered by ticking an open item or by a note, never by picks', () => {
    const card = { kind: 'todo' as const, items };
    expect(decisionAnswerProblem(card, { action: 'tick', item: 'b' })).toBeNull();
    expect(decisionAnswerProblem(card, { action: 'tick', item: 'a' })).not.toBeNull();
    expect(decisionAnswerProblem(card, { action: 'tick', item: 'zz' })).not.toBeNull();
    expect(decisionAnswerProblem(card, { action: 'answer' })).not.toBeNull();
    expect(decisionAnswerProblem(card, { action: 'answer', note: 'paid' })).toBeNull();
    expect(decisionAnswerProblem({ kind: 'yesno' }, { action: 'tick', item: 'b' })).not.toBeNull();
  });

  it('sends a turn for a tick and a note, and none for a dismissal', () => {
    expect(decisionSendsTurn({ kind: 'todo' }, { action: 'tick', item: 'b' })).toBe(true);
    expect(decisionSendsTurn({ kind: 'todo' }, { action: 'answer', note: 'x' })).toBe(true);
    expect(decisionSendsTurn({ kind: 'todo' }, { action: 'dismiss' })).toBe(false);
  });

  it('tells the agent what is left, and reads back as a record', () => {
    expect(formatTickTurn('Things to do', 'Pay the label', 2)).toBe(
      '[Ticked] Pay the label\n2 left on: Things to do',
    );
    expect(formatTickTurn('Things to do', 'Post it', 0)).toBe(
      '[Ticked] Post it\nAll done on: Things to do',
    );
    expect(parseDecisionTurn(formatTickTurn('Things to do', 'Pay the label', 2))).toEqual({
      kind: 'ticked',
      title: 'Pay the label',
      answer: '2 left on: Things to do',
      draft: null,
      note: null,
    });
  });
});
