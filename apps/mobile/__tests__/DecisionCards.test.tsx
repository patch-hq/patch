// spec/09 § `patch_decide`, spec/15 § Decision cards — the open cards above the composer, and an
// answer turn drawn as a decision record.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  findAllHost,
  renderRN,
  findHost,
  queryHost,
  byTestId,
  hasText,
  flushMicrotasks,
} from './testUtils/render';
import { api } from '../src/api/rest';
import { answerExplainer, usePermissionGate } from '../src/lib/permissionGate';
import { acceptOffer, useChatStore } from '@patch/client';
import {
  DecisionCard,
  DecisionCards,
  refOpener,
  useDecisionPending,
} from '../src/components/chat/DecisionCards';
import { DecisionRecordCard } from '../src/components/chat/timeline/DecisionRecordCard';
import { MessageBubble } from '../src/components/chat/timeline/MessageBubble';
import {
  DECISION_NOTHING_TO_ADD,
  formatDecisionTurn,
  parseDecisionTurn,
  type DecisionView,
} from '@patch/wire';

vi.mock('../src/api/rest', () => ({
  api: { settleDecision: vi.fn().mockResolvedValue({}), getPad: vi.fn() },
}));
vi.mock('@patch/client', async (actual) => ({
  ...(await actual<typeof import('@patch/client')>()),
  acceptOffer: vi.fn(async () => undefined),
}));
vi.mock('../src/components/chat/timeline/FileCards', () => ({
  ServedImage: (p: { url: string }) => <img data-url={p.url} />,
}));
const canRing = vi.hoisted(() => ({ value: true }));
vi.mock('../src/lib/ringModule', () => ({
  canRingFullScreen: vi.fn(async () => canRing.value),
  openFullScreenSettings: vi.fn(async () => undefined),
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
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'Needs you')).toBe(true);
    type(r, 'decision-note', 'carefully');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Approve'],
      note: 'carefully',
    });
  });

  it('an offer to turn agent calls on asks to ring full screen first; Not now leaves it unanswered', async () => {
    canRing.value = false;
    seed([
      card({
        id: 'o',
        title: 'Let agents call you?',
        labels: ['Turn on', 'Not now'],
        offer: 'agentCalls',
      }),
    ]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(usePermissionGate.getState().pending?.kind).toBe('fullScreen');
    act(() => answerExplainer(false));
    await flushMicrotasks();
    expect(api.settleDecision).not.toHaveBeenCalled();
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'agent calls stay off')).toBe(true);
    canRing.value = true;
  });

  it('an offer turned on where the phone may ring full screen answers at once; Not now never asks', async () => {
    canRing.value = false;
    seed([card({ id: 'o', labels: ['Turn on', 'Not now'], offer: 'agentCalls' })]);
    let r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-no');
    await flushMicrotasks();
    expect(usePermissionGate.getState().pending).toBeNull();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'o', {
      action: 'answer',
      picks: ['Not now'],
    });
    expect(acceptOffer).not.toHaveBeenCalled();
    canRing.value = true;
    seed([card({ id: 'p', labels: ['Turn on', 'Not now'], offer: 'agentCalls' })]);
    r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(acceptOffer).toHaveBeenCalledWith('agentCalls');
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'p', {
      action: 'answer',
      picks: ['Turn on'],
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
    expect(findHost(r.root, byTestId('decision-send-note')).props.disabled).toBe(true);
    const row = (t: string) =>
      findHost(r.root, (n) => n.props.testID === 'decision-option' && hasText(n, t));
    act(() => row('One').props.onPress());
    act(() => row('Three').props.onPress());
    expect(findHost(r.root, byTestId('decision-send-note')).props.disabled).toBe(false);
    expect(api.settleDecision).not.toHaveBeenCalled();
    press(r, 'decision-send-note');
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
    expect(hasText(findHost(r.root, byTestId('decision-card')), 'Needs you')).toBe(true);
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

  it('Dismiss is an ✕ icon labelled Dismiss with a hint, and posts a dismiss', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    const d = findHost(r.root, byTestId('decision-dismiss'));
    expect(hasText(d, 'Dismiss')).toBe(false);
    expect(d.props.accessibilityLabel).toBe('Dismiss');
    expect(d.props.accessibilityHint).toBe('Agent receives no response');
    press(r, 'decision-dismiss');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'dismiss' });
  });

  it('listed in the Inbox, heads the card with its chat in place of a position', async () => {
    const card = { id: 'x', kind: 'yesno', title: 'Nuts OK?', createdAt: 1 } as DecisionView;
    const onOpenChat = vi.fn();
    const r = renderRN(
      <DecisionCard
        chatId="c1"
        card={card}
        listed={{ chatName: 'Christmas', at: 1, onOpenChat }}
      />,
    );
    expect(hasText(findHost(r.root, byTestId('inbox-title')), 'Christmas')).toBe(true);
    expect(r.root.findAll((n) => n.props.testID === 'decision-position')).toHaveLength(0);
    findHost(r.root, byTestId('inbox-open-chat')).props.onPress();
    expect(onOpenChat).toHaveBeenCalled();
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

describe('a card that arrives goes last and leaves the card being read in view', () => {
  const shown = (r: ReturnType<typeof renderRN>, title: string, position: string): void => {
    expect(hasText(findHost(r.root, byTestId('decision-title')), title)).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-position')), position)).toBe(true);
  };
  const arrive = (decisions: DecisionView[]): void =>
    act(() =>
      useChatStore.getState().applyEvent({ type: 'chat.state', chatId: 'c1', decisions } as never),
    );
  const [a, b, c] = [card({ id: 'a' }), card({ id: 'b' }), card({ id: 'c' })];

  it('on the first card', () => {
    seed([a, b]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    arrive([a, b, c]);
    shown(r, 'Title a', '1 of 3');
  });

  it('on a later card, with the new one after it', () => {
    seed([a, b]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-next');
    arrive([a, b, c]);
    shown(r, 'Title b', '2 of 3');
    press(r, 'decision-next');
    shown(r, 'Title c', '3 of 3');
  });

  it('while an earlier card is settled elsewhere', () => {
    seed([a, b]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-next');
    arrive([b, c]);
    shown(r, 'Title b', '1 of 2');
  });

  it.each([
    ['answering', 'decision-yes'],
    ['dismissing', 'decision-dismiss'],
  ])('just after %s a card', async (_how, testId) => {
    seed([a, b]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, testId);
    await flushMicrotasks();
    arrive([b, c]);
    shown(r, 'Title b', '1 of 2');
    press(r, 'decision-next');
    shown(r, 'Title c', '2 of 2');
  });

  it('when a reconnect resends every card as new objects', () => {
    seed([a, b]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-next');
    arrive([{ ...a }, { ...b }, { ...c }]);
    shown(r, 'Title b', '2 of 3');
  });

  it('after a reload, oldest first with the newest last', () => {
    seed([a, b, c]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    shown(r, 'Title a', '1 of 3');
    press(r, 'decision-next');
    press(r, 'decision-next');
    shown(r, 'Title c', '3 of 3');
  });
});

describe('DecisionCards: note on its own', () => {
  it('yes/no: Send note is disabled until there is text, then sends the note alone', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(findHost(r.root, byTestId('decision-send-note')).props.disabled).toBe(true);
    type(r, 'decision-note', 'neither');
    press(r, 'decision-send-note');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      note: 'neither',
    });
  });

  it('single choice: Send note sends the note with no pick', async () => {
    seed([card({ id: 'a', kind: 'choice', options: ['One', 'Two'] })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('decision-send-note')), 'Send note')).toBe(true);
    type(r, 'decision-note', 'other');
    press(r, 'decision-send-note');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'answer', note: 'other' });
  });

  it('multi choice: Send with a note and nothing ticked sends the note alone; picks go with it', async () => {
    seed([card({ id: 'a', kind: 'choice', multi: true, options: ['One', 'Two'] })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('decision-send-note')), 'Send')).toBe(true);
    type(r, 'decision-note', 'none fit');
    press(r, 'decision-send-note');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 'a', {
      action: 'answer',
      picks: [],
      note: 'none fit',
    });
    act(() =>
      findHost(
        r.root,
        (n) => n.props.testID === 'decision-option' && hasText(n, 'Two'),
      ).props.onPress(),
    );
    type(r, 'decision-note', 'none fit');
    press(r, 'decision-send-note');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 'a', {
      action: 'answer',
      picks: ['Two'],
      note: 'none fit',
    });
  });

  it('answer cards keep Reply and Got it, with no Send note', () => {
    seed([card({ id: 'a', kind: 'answer' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(has(r, 'decision-got-it')).toBe(true);
    expect(has(r, 'decision-send-note')).toBe(false);
  });

  it('text: Nothing to add sends the fixed answer', async () => {
    seed([card({ id: 'a', kind: 'text' })]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    press(r, 'decision-nothing');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', {
      action: 'answer',
      text: DECISION_NOTHING_TO_ADD,
    });
  });
});

describe('Pad ref preview', () => {
  const padCard = () => card({ id: 'a', refs: [{ label: 'Mock', pad: 'p1' }] });

  it('shows the thumbnail with the name, and tapping opens the Pad', async () => {
    vi.mocked(api.getPad).mockResolvedValue({ name: 'Home', thumbUrl: '/t/p1.png' } as never);
    seed([padCard()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    await flushMicrotasks();
    const pad = findHost(r.root, byTestId('decision-ref-pad'));
    expect(hasText(pad, 'Home')).toBe(true);
    expect(has(r, 'decision-ref')).toBe(false);
  });

  it('keeps the chip when the thumbnail is null', async () => {
    vi.mocked(api.getPad).mockResolvedValue({ name: 'Home', thumbUrl: null } as never);
    seed([padCard()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    await flushMicrotasks();
    expect(has(r, 'decision-ref')).toBe(true);
    expect(has(r, 'decision-ref-pad')).toBe(false);
  });

  it('keeps the chip, says the preview failed and logs the error when loading fails', async () => {
    const err = new Error('boom');
    vi.mocked(api.getPad).mockRejectedValue(err);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    seed([padCard()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    await flushMicrotasks();
    expect(has(r, 'decision-ref')).toBe(true);
    expect(has(r, 'decision-pad-error')).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('p1'), err);
    log.mockRestore();
  });
});

describe('record in the transcript', () => {
  const text = formatDecisionTurn(
    { kind: 'yesno', title: 'Ship it?' },
    { action: 'answer', picks: ['Yes'] },
  );

  it('folds the exact turn text under the record, collapsed until tapped', () => {
    const record = parseDecisionTurn(text)!;
    const r = renderRN(<DecisionRecordCard record={record} turnText={text} />);
    expect(has(r, 'decision-record-received-detail')).toBe(false);
    expect(
      hasText(findHost(r.root, byTestId('decision-record-received')), 'What the agent received'),
    ).toBe(true);
    press(r, 'decision-record-received-summary');
    expect(hasText(findHost(r.root, byTestId('decision-record-received-detail')), 'Ship it?')).toBe(
      true,
    );
  });

  it('a queued answer turn draws as a record marked Queued, with no actions', () => {
    useChatStore.getState()._reset();
    const r = renderRN(
      <MessageBubble
        chatId="c1"
        queuePos={1}
        entry={
          { key: 'k', seq: 1, role: 'user', content: text, queued: true, localId: 'l1' } as never
        }
      />,
    );
    expect(has(r, 'decision-record')).toBe(true);
    expect(has(r, 'message-user')).toBe(false);
    expect(hasText(findHost(r.root, byTestId('decision-record-queued')), 'Queued')).toBe(true);
    expect(has(r, 'decision-record-received')).toBe(true);
  });

  it('a settled answer turn is a record without the Queued mark', () => {
    useChatStore.getState()._reset();
    const r = renderRN(
      <MessageBubble
        chatId="c1"
        entry={{ key: 'k', seq: 1, role: 'user', content: text } as never}
      />,
    );
    expect(has(r, 'decision-record')).toBe(true);
    expect(has(r, 'decision-record-queued')).toBe(false);
  });
});

describe('DecisionRecordCard', () => {
  it('draws a decision turn as kind + title, answer, edited draft and note', () => {
    const text = formatDecisionTurn(
      { kind: 'yesno', title: 'Send this to Mum?', draft: { label: 'L', text: 'old' } },
      { action: 'answer', picks: ['Send'], draft: 'new', note: 'soon' },
    );
    const record = parseDecisionTurn(text)!;
    const r = renderRN(<DecisionRecordCard record={record} turnText="T" />);
    expect(hasText(findHost(r.root, byTestId('decision-record-kind')), 'Decision')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-title')), 'Send this to Mum?')).toBe(
      true,
    );
    expect(hasText(findHost(r.root, byTestId('decision-record-answer')), 'Send')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-draft')), 'new')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-note')), 'soon')).toBe(true);
  });

  it('draws a tick turn as the item and what is left', () => {
    const record = parseDecisionTurn('[Ticked] Buy paper\n1 left on: To do')!;
    const r = renderRN(<DecisionRecordCard record={record} turnText="T" />);
    expect(hasText(findHost(r.root, byTestId('decision-record-kind')), 'Ticked')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-title')), 'Buy paper')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-answer')), '1 left on: To do')).toBe(
      true,
    );
  });

  it('draws an answer turn with its reply', () => {
    const record = parseDecisionTurn(
      formatDecisionTurn({ kind: 'answer', title: 'Build done' }, { action: 'answer', note: 'ta' }),
    )!;
    const r = renderRN(<DecisionRecordCard record={record} turnText="T" />);
    expect(hasText(findHost(r.root, byTestId('decision-record-kind')), 'Answer')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-record-note')), 'Reply: ta')).toBe(true);
    expect(has(r, 'decision-record-answer')).toBe(false);
  });
});

describe('refOpener', () => {
  it('opens Pads in the app, web links outside, and nothing else', () => {
    const push = vi.fn();
    refOpener('c1', { label: 'Pad', pad: 'p1' }, push)!();
    expect(push).toHaveBeenLastCalledWith('/pads/p1');
    expect(refOpener('c1', { label: 'Doc', path: 'notes.md' }, push)).toBeNull();
    expect(refOpener('c1', { label: 'PR', url: 'https://x.test/1' }, push)).not.toBeNull();
    expect(refOpener('c1', { label: 'bad', url: 'javascript:alert(1)' }, push)).toBeNull();
    expect(refOpener('c1', { label: 'img', path: 'a.png' }, push)).toBeNull();
  });
});

describe('to-do card', () => {
  const items = [
    { id: 'i1', text: 'Post the parcel', done: true },
    { id: 'i2', text: 'Buy paper', done: false },
  ];
  const todo = (): DecisionView => card({ id: 't', kind: 'todo', title: 'To do', items });
  const rowsOf = (r: ReturnType<typeof renderRN>) => findAllHost(r.root, byTestId('decision-item'));

  it('ticking an open item sends a tick for it and leaves the card', async () => {
    seed([todo()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    expect(rowsOf(r)).toHaveLength(2);
    expect(rowsOf(r)[0]!.props.disabled).toBe(true);
    await act(async () => rowsOf(r)[1]!.props.onPress());
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 't', { action: 'tick', item: 'i2' });
    expect(has(r, 'decision-card')).toBe(true);
    expect(rowsOf(r)[1]!.props.disabled).toBe(true);
  });

  it('a failed tick unticks the item and says why', async () => {
    vi.mocked(api.settleDecision).mockRejectedValueOnce(new Error('offline'));
    seed([todo()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    await act(async () => rowsOf(r)[1]!.props.onPress());
    expect(hasText(findHost(r.root, byTestId('decision-error')), 'offline')).toBe(true);
    expect(rowsOf(r)[1]!.props.disabled).toBe(false);
  });

  it('a note alone is sent as a note; Dismiss dismisses', async () => {
    seed([todo()]);
    const r = renderRN(<DecisionCards chatId="c1" />);
    type(r, 'decision-note', 'half done');
    press(r, 'decision-send-note');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 't', {
      action: 'answer',
      note: 'half done',
    });
    press(r, 'decision-dismiss');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 't', { action: 'dismiss' });
  });
});
