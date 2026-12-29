// The one set of rules for answering a card with a message (spec/09 § `patch_decide`).

import { describe, expect, it } from 'vitest';
import {
  ChatInputEvent,
  answerPlaceholder,
  chatLink,
  decisionAnswer,
  decisionTurnText,
  linkedCardId,
  type DecisionView,
} from '../src/index.js';

const base = { createdAt: 1 };
const card = (c: Partial<DecisionView> & Pick<DecisionView, 'kind'>): DecisionView =>
  ({ id: 'c1', title: 'Pick', ...base, ...c }) as DecisionView;

const yesno = card({ kind: 'yesno', labels: ['Send', "Don't send"] });
const choice = card({ kind: 'choice', options: ['A', 'B'] });
const multi = card({ kind: 'choice', options: ['A', 'B'], multi: true });
const text = card({ kind: 'text' });
const finding = card({ kind: 'answer' });
const todo = card({ kind: 'todo', items: [{ id: 'i', text: 'Post it', done: false }] });
const draft = card({ kind: 'yesno', draft: { label: 'WhatsApp', text: 'Hi' } });

describe('decisionAnswer', () => {
  it('puts the answer on the text of a text card and the note on the message of any other', () => {
    expect(decisionAnswer(text, { text: ' Bob ' })).toMatchObject({
      ok: true,
      message: 'Bob',
      action: { text: 'Bob' },
    });
    expect(decisionAnswer(yesno, { text: 'why', picks: ['Send'] })).toMatchObject({
      ok: true,
      message: 'why',
      answers: { decisionId: 'c1', picks: ['Send'] },
      action: { picks: ['Send'], note: 'why' },
    });
  });

  it('takes a note or a file alone as none of the options on yesno and choice, nothing alone', () => {
    for (const c of [yesno, choice]) {
      expect(decisionAnswer(c, { text: 'neither' }).ok).toBe(true);
      expect(decisionAnswer(c, { text: '', attached: true }).ok).toBe(true);
      expect(decisionAnswer(c, { text: '  ' })).toEqual({ ok: false, problem: expect.any(String) });
    }
  });

  it('refuses picks that are not the card’s, too many, or repeated', () => {
    expect(decisionAnswer(yesno, { text: '', picks: ['Yes'] }).ok).toBe(false);
    expect(decisionAnswer(choice, { text: '', picks: ['C'] }).ok).toBe(false);
    expect(decisionAnswer(choice, { text: '', picks: ['A', 'B'] }).ok).toBe(false);
    expect(decisionAnswer(multi, { text: '', picks: ['A', 'B'] }).ok).toBe(true);
    expect(decisionAnswer(multi, { text: '', picks: ['A', 'A'] }).ok).toBe(false);
  });

  it('needs typed text on a text card, whatever is attached', () => {
    expect(decisionAnswer(text, { text: '', attached: true }).ok).toBe(false);
  });

  it('takes a reply or a note on an answer and a to-do card, and files alone count as one', () => {
    for (const c of [finding, todo]) {
      expect(decisionAnswer(c, { text: '' }).ok).toBe(false);
      expect(decisionAnswer(c, { text: 'ok' }).ok).toBe(true);
      expect(decisionAnswer(c, { text: '', attached: true }).ok).toBe(true);
    }
    expect(decisionAnswer(finding, { text: 'ok', picks: ['x'] }).ok).toBe(false);
  });

  it('takes an edited draft only on a card that has one', () => {
    expect(decisionAnswer(draft, { text: '', picks: ['Yes'], draft: 'Hi x' }).ok).toBe(true);
    expect(decisionAnswer(yesno, { text: '', picks: ['Send'], draft: 'x' }).ok).toBe(false);
  });

  it('refuses a note longer than a card holds', () => {
    expect(decisionAnswer(text, { text: 'x'.repeat(4000) }).ok).toBe(true);
    expect(decisionAnswer(text, { text: 'x'.repeat(4001) }).ok).toBe(false);
  });

  it('reads an unknown kind as one a newer app answers', () => {
    expect(decisionAnswer(card({ kind: 'poll' as never }), { text: 'x' }).ok).toBe(false);
  });
});

describe('decisionTurnText', () => {
  it('is the turn the host writes, so a queued answer is drawn as its record', () => {
    expect(decisionTurnText(choice, { decisionId: 'c1', picks: ['A'] }, ' because ')).toBe(
      '[Decision] Pick\nOptions: A | B\nAnswer: A\nNote: because',
    );
    expect(decisionTurnText(todo, { decisionId: 'c1' }, 'done')).toBe('[Answer] Pick\nReply: done');
  });
});

describe('answerPlaceholder', () => {
  it('names what the composer does for the card up', () => {
    expect(
      ['yesno', 'choice', 'text', 'answer', 'todo', 'other'].map((k) =>
        answerPlaceholder(k as never),
      ),
    ).toEqual([
      'Type another answer',
      'Type another answer',
      'Type an answer',
      'Reply',
      'Add a note',
      'Type another answer',
    ]);
  });
});

describe('chat.input answers', () => {
  const input = { type: 'chat.input', chatId: 'c', message: 'x', localId: 'l' };
  it('is a card id with picks and a draft, and nothing else', () => {
    expect(
      ChatInputEvent.safeParse({ ...input, answers: { decisionId: 'c1', picks: ['A'] } }).success,
    ).toBe(true);
    expect(ChatInputEvent.safeParse({ ...input, answers: { picks: ['A'] } }).success).toBe(false);
    expect(
      ChatInputEvent.safeParse({ ...input, answers: { decisionId: 'c1', note: 'x' } }).success,
    ).toBe(false);
    expect(
      ChatInputEvent.safeParse({
        ...input,
        answers: { decisionId: 'c1', picks: Array(9).fill('a') },
      }).success,
    ).toBe(false);
  });
});

describe('a link to a card', () => {
  it('names the card after the chat, and reads it back', () => {
    expect(chatLink('c 1', 'k/2')).toBe('patch://chats/c%201?card=k%2F2');
    expect(linkedCardId(chatLink('c 1', 'k/2'))).toBe('k/2');
    expect(chatLink('c1')).toBe('patch://chats/c1');
    expect(linkedCardId('patch://chats/c1')).toBeNull();
    expect(linkedCardId('/chats/c1?x=1&card=z#top')).toBe('z');
  });
});
