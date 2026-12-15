// spec/09 § `patch_decide`, spec/15 § Decision cards — the open cards above the composer, and an
// answer turn drawn as a decision record.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  hasText,
  flushMicrotasks,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { useChatStore } from '../src/stores/chatStore';
import { DecisionCards, refOpener, useDecisionPending } from '../src/components/chat/DecisionCards';
import { DecisionRecordCard } from '../src/components/chat/timeline/DecisionRecordCard';
import { formatDecisionTurn, parseDecisionTurn, type DecisionView } from '@patch/wire';

vi.mock('../src/api/rest', () => ({
  api: { settleDecision: vi.fn().mockResolvedValue({}) },
}));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn(), safeSend: vi.fn() }) }));

const card = (extra: Partial<DecisionView> & { id: string }): DecisionView => ({
  kind: 'yesno',
  title: `Title ${extra.id}`,
  createdAt: 1,
  ...extra,
});

function seed(decisions: DecisionView[]): void {
  useChatStore.getState()._reset();
  useDecisionPending.setState({ byKey: {} });
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      name: 'Chat',
      hostId: 'd1',
      folder: '/p',
      chatStatus: { state: 'waiting_for_user', since: 0 },
      permissionMode: 'auto',
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
      decisions,
    },
  ]);
}

const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onPress());
const type = (r: ReturnType<typeof renderRN>, id: string, text: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onChangeText(text));
const has = (r: ReturnType<typeof renderRN>, id: string): boolean =>
  queryHost(r.root, byTestId(id)) !== null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.settleDecision).mockResolvedValue({});
});

describe('DecisionCards', () => {
  it('is absent with no open cards', () => {
    seed([]);
    expect(has(renderRN(<DecisionCards chatId="c1" />), 'decision-card')).toBe(false);
  });

  it('yes/no: one tap answers, sending a typed note', async () => {
    seed([card({ id: 'a', labels: ['Approve', 'Reject'] })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'Approve')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'Decision')).toBe(true);
    type(r, 'decision-note', 'carefully');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Approve'],
      note: 'carefully',
    });
  });

  it('yes/no with no note sends none; the second button is the second label', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-no');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'answer', picks: ['No'] });
  });

  it('a draft shows in full, and an edit goes with the answer and is marked Edited', async () => {
    seed([card({ id: 'a', draft: { label: 'WhatsApp to Mum', text: 'Hi Mum' } })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('decision-draft-text')), 'Hi Mum')).toBe(true);
    press(r, 'decision-draft-edit');
    type(r, 'decision-draft-input', 'Hi Mum x');
    expect(hasText(findHost(r.root, byTestId('decision-draft')), 'Edited')).toBe(true);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Yes'],
      draft: 'Hi Mum x',
    });
  });

  it('an unedited draft is not sent', async () => {
    seed([card({ id: 'a', draft: { label: 'L', text: 'Hi' } })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-draft-edit');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Yes'],
    });
  });

  it('single choice: tapping a row answers at once', async () => {
    seed([card({ id: 'a', kind: 'choice', options: ['One', 'Two'] })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(has(r, 'decision-send')).toBe(false);
    act(() =>
      findHost(
        r.root,
        (n) => n.props.testID === 'decision-option' && hasText(n, 'Two'),
      ).props.onPress(),
    );
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Two'],
    });
  });

  it('multi choice: Send needs a pick, then sends every pick', async () => {
    seed([card({ id: 'a', kind: 'choice', multi: true, options: ['One', 'Two', 'Three'] })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(findHost(r.root, byTestId('decision-send')).props.disabled).toBe(true);
    const row = (t: string) =>
      findHost(r.root, (n) => n.props.testID === 'decision-option' && hasText(n, t));
    act(() => row('One').props.onPress());
    act(() => row('Three').props.onPress());
    expect(findHost(r.root, byTestId('decision-send')).props.disabled).toBe(false);
    expect(api.settleDecision).not.toHaveBeenCalled();
    press(r, 'decision-send');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['One', 'Three'],
    });
  });

  it('text: Send needs text, and the typed answer is the reply', async () => {
    seed([card({ id: 'a', kind: 'text' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(has(r, 'decision-note')).toBe(false);
    expect(findHost(r.root, byTestId('decision-send')).props.disabled).toBe(true);
    type(r, 'decision-text', '   ');
    expect(findHost(r.root, byTestId('decision-send')).props.disabled).toBe(true);
    type(r, 'decision-text', ' blue ');
    press(r, 'decision-send');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'answer', text: 'blue' });
  });

  it('answer: Got it posts a bare answer, or one with the reply note', async () => {
    seed([card({ id: 'a', kind: 'answer' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'Answer')).toBe(true);
    expect(findHost(r.root, byTestId('decision-note')).props.placeholder).toBe('Reply (optional)');
    press(r, 'decision-got-it');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 'a', { action: 'answer' });
    type(r, 'decision-note', 'thanks');
    press(r, 'decision-got-it');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 'a', {
      action: 'answer',
      note: 'thanks',
    });
  });

  it('Dismiss this one posts a dismiss', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-dismiss');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'dismiss' });
  });

  it('arrows step through the cards, keeping what was typed on each', () => {
    seed([card({ id: 'a' }), card({ id: 'b' }), card({ id: 'c' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    const pos = () => hasText(findHost(r.root, byTestId('decision-position')), '1 of 3');
    expect(pos()).toBe(true);
    expect(findHost(r.root, byTestId('decision-prev')).props.disabled).toBe(true);
    type(r, 'decision-note', 'on a');
    press(r, 'decision-next');
    expect(hasText(findHost(r.root, byTestId('decision-position')), '2 of 3')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title b')).toBe(true);
    expect(findHost(r.root, byTestId('decision-note')).props.value).toBe('');
    press(r, 'decision-prev');
    expect(findHost(r.root, byTestId('decision-note')).props.value).toBe('on a');
    press(r, 'decision-next');
    press(r, 'decision-next');
    expect(findHost(r.root, byTestId('decision-next')).props.disabled).toBe(true);
  });

  it('moves to the next card when one is settled, and goes when none are left', async () => {
    seed([card({ id: 'a' }), card({ id: 'b' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    act(() =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId: 'c1',
        decisions: [card({ id: 'b' })],
      } as never),
    );
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title b')).toBe(true);
    act(() =>
      useChatStore
        .getState()
        .applyEvent({ type: 'chat.state', chatId: 'c1', decisions: [] } as never),
    );
    expect(has(r, 'decision-card')).toBe(false);
  });

  it('shows the server’s message on the card when the post fails, and keeps the note', async () => {
    vi.mocked(api.settleDecision).mockRejectedValueOnce(new Error('decision_not_open'));
    seed([card({ id: 'a' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    type(r, 'decision-note', 'keep me');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(hasText(findHost(r.root, byTestId('decision-error')), 'decision_not_open')).toBe(true);
    expect(findHost(r.root, byTestId('decision-note')).props.value).toBe('keep me');
  });

  it('a chat.state without decisions leaves the cards alone', () => {
    seed([card({ id: 'a' })]);
    useChatStore.getState().applyEvent({ type: 'chat.state', chatId: 'c1' } as never);
    expect(useChatStore.getState().chats.c1!.decisions).toHaveLength(1);
  });
});

describe('DecisionRecordCard', () => {
  it('draws a decision turn as kind + title, answer, edited draft and note', () => {
    const text = formatDecisionTurn(
      { kind: 'yesno', title: 'Send this to Mum?', draft: { label: 'L', text: 'old' } },
      { action: 'answer', picks: ['Send'], draft: 'new', note: 'soon' },
    );
    const record = parseDecisionTurn(text)!;
    const r = renderRN(<DecisionRecordCard record={record} />);
    expect(hasText(findHost(r.root, byTestId('decision-record-kind')), 'Decision')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-title')), 'Send this to Mum?')).toBe(
      true,
    );
    expect(hasText(findHost(r.root, byTestId('decision-record-answer')), 'Send')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-draft')), 'new')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-note')), 'soon')).toBe(true);
  });

  it('draws an answer turn with its reply', () => {
    const record = parseDecisionTurn(
      formatDecisionTurn({ kind: 'answer', title: 'Build done' }, { action: 'answer', note: 'ta' }),
    )!;
    const r = renderRN(<DecisionRecordCard record={record} />);
    expect(hasText(findHost(r.root, byTestId('decision-record-kind')), 'Answer')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-note')), 'Reply: ta')).toBe(true);
    expect(has(r, 'decision-record-answer')).toBe(false);
  });
});

describe('refOpener', () => {
  it('opens Pads and documents in the app, web links outside, and nothing else', () => {
    const push = vi.fn();
    refOpener('c1', { label: 'Pad', pad: 'p1' }, push)!();
    expect(push).toHaveBeenLastCalledWith('/pads/p1');
    refOpener('c1', { label: 'Doc', path: 'notes.md' }, push)!();
    expect(push).toHaveBeenLastCalledWith(
      expect.objectContaining({ params: { chatId: 'c1', path: 'notes.md' } }),
    );
    expect(refOpener('c1', { label: 'PR', url: 'https://x.test/1' }, push)).not.toBeNull();
    expect(refOpener('c1', { label: 'bad', url: 'javascript:alert(1)' }, push)).toBeNull();
    expect(refOpener('c1', { label: 'img', path: 'a.png' }, push)).toBeNull();
  });
});
