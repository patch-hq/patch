// spec/15 § Decision cards — what an open card is made of: offers, drafts, Pad refs, to-do items, Dismiss, and an answer
// drawn as a decision record in the transcript.

import React from 'react';
import { Alert } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  byTestId,
  findAllHost,
  findHost,
  flushMicrotasks,
  hasText,
  queryHost,
  renderRN,
  update,
} from './testUtils/render';
import { seedSettings } from './testUtils/settingsFixtures';
import { resetOutbox } from './testUtils/outbox';
import { __clearAllMmkv } from './stubs/mmkv';
import { api } from '../src/api/rest';
import { getWs } from '../src/api/ws';
import { answerExplainer, usePermissionGate } from '../src/lib/permissionGate';
import {
  acceptOffer,
  outbox,
  shownCards,
  useChatStore,
  useComposerDraftStore,
  useDeckStore,
  usePresenceStore,
} from '@patch/client';
import {
  decisionTurnText,
  formatDecisionTurn,
  parseDecisionTurn,
  type DecisionView,
} from '@patch/wire';
import { useUiStore } from '../src/stores/uiStore';
import { PopoverHost } from '../src/components/ui/PopoverHost';
import { DecisionRecordCard } from '../src/components/chat/timeline/DecisionRecordCard';
import { MessageBubble } from '../src/components/chat/timeline/MessageBubble';
import { refOpener } from '../src/components/chat/decisions/DecisionRefs';

vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));
vi.mock('../src/api/rest', () => ({
  api: {
    settleDecision: vi.fn().mockResolvedValue({}),
    getPad: vi.fn(),
    skills: vi.fn().mockResolvedValue({ skills: [] }),
    uploadAttachment: vi.fn(),
  },
}));
vi.mock('@patch/client', async (actual) => ({
  ...(await actual<typeof import('@patch/client')>()),
  acceptOffer: vi.fn(async () => undefined),
}));
vi.mock('../src/components/chat/timeline/ServedImage', () => ({
  ServedImage: (p: { url: string }) => <img data-url={p.url} />,
}));
const canRing = vi.hoisted(() => ({ value: true }));
vi.mock('../src/lib/ringModule', () => ({
  canRingFullScreen: vi.fn(async () => canRing.value),
  openFullScreenSettings: vi.fn(async () => undefined),
}));

import { ComposerArea } from '../src/components/chat/ComposerArea';

const card = (extra: Partial<DecisionView> & { id: string }): DecisionView => ({
  kind: 'yesno',
  title: `Title ${extra.id}`,
  createdAt: 1,
  ...extra,
});

/** One open card, with the dock open on it. */
function seedOpen(...decisions: DecisionView[]): void {
  useChatStore.getState()._reset();
  useDeckStore.setState({ decks: {} });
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
  useDeckStore.getState().received('c1', shownCards('c1'), false);
  useDeckStore.getState().openCard('c1', decisions[0]!.id);
}

const Dock = (): React.ReactElement => (
  <PopoverHost>
    <ComposerArea chatId="c1" folder="/p" agents={[]} />
  </PopoverHost>
);
type R = ReturnType<typeof renderRN>;
const has = (r: R, id: string): boolean => queryHost(r.root, byTestId(id)) !== null;
const get = (r: R, id: string) => findHost(r.root, byTestId(id));
const press = (r: R, id: string): void => act(() => get(r, id).props.onPress());
const type = (r: R, id: string, text: string): void =>
  act(() => get(r, id).props.onChangeText(text));

let sent: Array<{ message: string; answers?: unknown }> = [];
let clock = 0;

beforeEach(() => {
  vi.clearAllMocks();
  seedSettings();
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  vi.mocked(api.settleDecision).mockResolvedValue({});
  // Every press is long after the card appeared.
  vi.spyOn(Date, 'now').mockImplementation(() => (clock += 1000));
  sent = [];
  vi.spyOn(getWs(), 'send').mockImplementation((event) => {
    if (event.type !== 'chat.input') return undefined;
    sent.push(event);
    queueMicrotask(() => outbox.ack(event.chatId, event.localId));
    return undefined;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetOutbox();
});

describe('an offer', () => {
  it('to turn agent calls on asks to ring full screen first; refused, it is a toast and the card stays unanswered', async () => {
    canRing.value = false;
    seedOpen(card({ id: 'o', labels: ['Turn on', 'Not now'], offer: 'agentCalls' }));
    const r = renderRN(<Dock />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(usePermissionGate.getState().pending?.kind).toBe('fullScreen');
    act(() => answerExplainer(false));
    await flushMicrotasks();
    expect(sent).toHaveLength(0);
    expect(acceptOffer).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.at(-1)?.detail).toContain('agent calls stay off');
    expect(has(r, 'decision-card')).toBe(true);
    canRing.value = true;
  });

  it('turned on where the phone may ring full screen, it is accepted and answered; Not now never asks', async () => {
    canRing.value = false;
    seedOpen(card({ id: 'o', labels: ['Turn on', 'Not now'], offer: 'agentCalls' }));
    let r = renderRN(<Dock />);
    press(r, 'decision-no');
    await flushMicrotasks();
    expect(usePermissionGate.getState().pending).toBeNull();
    expect(acceptOffer).not.toHaveBeenCalled();
    expect(sent[0]?.answers).toEqual({ decisionId: 'o', picks: ['Not now'] });
    canRing.value = true;
    seedOpen(card({ id: 'p', labels: ['Turn on', 'Not now'], offer: 'agentCalls' }));
    r = renderRN(<Dock />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(acceptOffer).toHaveBeenCalledWith('agentCalls');
    expect(sent[1]?.answers).toEqual({ decisionId: 'p', picks: ['Turn on'] });
  });
});

describe('a draft', () => {
  it('shows in full, and an edit goes with the answer, marked Edited', async () => {
    seedOpen(card({ id: 'a', draft: { label: 'WhatsApp to Mum', text: 'Hi Mum' } }));
    const r = renderRN(<Dock />);
    expect(hasText(get(r, 'decision-draft-text'), 'Hi Mum')).toBe(true);
    press(r, 'decision-draft-edit');
    type(r, 'decision-draft-input', 'Hi Mum x');
    expect(hasText(get(r, 'decision-draft'), 'Edited')).toBe(true);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({ decisionId: 'a', picks: ['Yes'], draft: 'Hi Mum x' });
  });

  it('is not sent when it was not edited, or edited back', async () => {
    seedOpen(card({ id: 'a', draft: { label: 'L', text: 'Hi' } }));
    const r = renderRN(<Dock />);
    press(r, 'decision-draft-edit');
    type(r, 'decision-draft-input', 'Hi!');
    type(r, 'decision-draft-input', 'Hi');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({ decisionId: 'a', picks: ['Yes'] });
  });
});

describe('Pad ref preview', () => {
  const padCard = () => card({ id: 'a', refs: [{ label: 'Mock', pad: 'p1' }] });

  it('shows the thumbnail with the name', async () => {
    vi.mocked(api.getPad).mockResolvedValue({ name: 'Home', thumbUrl: '/t/p1.png' } as never);
    seedOpen(padCard());
    const r = renderRN(<Dock />);
    await flushMicrotasks();
    expect(hasText(get(r, 'decision-ref-pad'), 'Home')).toBe(true);
    expect(has(r, 'decision-ref')).toBe(false);
  });

  it('keeps the chip when the thumbnail is null', async () => {
    vi.mocked(api.getPad).mockResolvedValue({ name: 'Home', thumbUrl: null } as never);
    seedOpen(padCard());
    const r = renderRN(<Dock />);
    await flushMicrotasks();
    expect(has(r, 'decision-ref')).toBe(true);
    expect(has(r, 'decision-ref-pad')).toBe(false);
  });

  it('keeps the chip, says the preview failed and logs the error when loading fails', async () => {
    const err = new Error('boom');
    vi.mocked(api.getPad).mockRejectedValue(err);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    seedOpen(padCard());
    const r = renderRN(<Dock />);
    await flushMicrotasks();
    expect(has(r, 'decision-ref')).toBe(true);
    expect(has(r, 'decision-pad-error')).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('p1'), err);
  });

  it('opens Pads in the app, web links outside, and nothing else', () => {
    const push = vi.fn();
    refOpener({ label: 'Pad', pad: 'p1' }, push)!();
    expect(push).toHaveBeenLastCalledWith('/pads/p1');
    expect(refOpener({ label: 'Doc', path: 'notes.md' }, push)).toBeNull();
    expect(refOpener({ label: 'PR', url: 'https://x.test/1' }, push)).not.toBeNull();
    expect(refOpener({ label: 'bad', url: 'javascript:alert(1)' }, push)).toBeNull();
  });
});

describe('to-do card', () => {
  const items = [
    { id: 'i1', text: 'Post the parcel', done: true },
    { id: 'i2', text: 'Buy paper', done: false },
  ];
  const todo = (): DecisionView => card({ id: 't', kind: 'todo', title: 'To do', items });
  const rowsOf = (r: R) => findAllHost(r.root, byTestId('decision-item'));

  it('ticking an open item sends a tick for it and keeps the card', async () => {
    seedOpen(todo());
    const r = renderRN(<Dock />);
    expect(rowsOf(r)[0]!.props.disabled).toBe(true);
    await act(async () => rowsOf(r)[1]!.props.onPress());
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 't', { action: 'tick', item: 'i2' });
    expect(rowsOf(r)[1]!.props.disabled).toBe(true);
  });

  it('a failed tick unticks the item and says why in a toast', async () => {
    vi.mocked(api.settleDecision).mockRejectedValueOnce(new Error('offline'));
    seedOpen(todo());
    const r = renderRN(<Dock />);
    await act(async () => rowsOf(r)[1]!.props.onPress());
    expect(useUiStore.getState().errors.at(-1)?.detail).toContain('offline');
    expect(rowsOf(r)[1]!.props.disabled).toBe(false);
  });

  it('what is typed is sent as the note; there are no answer buttons', async () => {
    seedOpen(todo());
    const r = renderRN(<Dock />);
    expect(has(r, 'decision-yes')).toBe(false);
    act(() =>
      findHost(r.root, (i) => i.props.placeholder === 'Add a note').props.onChangeText('half done'),
    );
    update(r, <Dock />);
    act(() =>
      findHost(r.root, (i) =>
        String(i.props.accessibilityLabel).startsWith('Send message'),
      ).props.onPress(),
    );
    await flushMicrotasks();
    expect(sent[0]).toMatchObject({ message: 'half done', answers: { decisionId: 't' } });
  });

  it('Dismiss in the ⋯ menu dismisses', async () => {
    seedOpen(todo());
    const r = renderRN(<Dock />);
    press(r, 'decision-more');
    press(r, 'decision-dismiss');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenLastCalledWith('c1', 't', { action: 'dismiss' });
  });

  it('Dismiss all is not offered for a single card', () => {
    seedOpen(todo());
    const r = renderRN(<Dock />);
    press(r, 'decision-more');
    expect(queryHost(r.root, byTestId('decision-dismiss-all'))).toBeNull();
  });

  it('Dismiss all asks, then dismisses the cards it counted that are still open', async () => {
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    seedOpen(card({ id: 'a' }), card({ id: 'b' }), card({ id: 'c' }));
    const r = renderRN(<Dock />);
    press(r, 'decision-more');
    press(r, 'decision-dismiss-all');
    const [title, , buttons] = alert.mock.calls[0]!;
    expect(title).toBe('Dismiss all 3?');
    expect(api.settleDecision).not.toHaveBeenCalled();
    act(() => seedOpen(card({ id: 'b' }), card({ id: 'c' }), card({ id: 'd' })));
    act(() => buttons!.find((b) => b.text === 'Dismiss all')!.onPress!());
    await flushMicrotasks();
    expect(vi.mocked(api.settleDecision).mock.calls).toEqual([
      ['c1', 'b', { action: 'dismiss' }],
      ['c1', 'c', { action: 'dismiss' }],
    ]);
    alert.mockRestore();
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
    press(r, 'decision-record-received-summary');
    expect(hasText(get(r, 'decision-record-received-detail'), 'Ship it?')).toBe(true);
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
    expect(hasText(get(r, 'decision-record-queued'), 'Queued')).toBe(true);
  });

  it('a message that answers a card still open is drawn as the record it will become', () => {
    seedOpen(card({ id: 'a', title: 'Ship it?' }));
    const answers = { decisionId: 'a', picks: ['Yes'] };
    const attachments = [{ id: 'f', name: 'plan.pdf', mimeType: 'application/pdf', kind: 'file' }];
    const entry = { key: 'k', seq: 1, role: 'user', content: 'soon', localId: 'l1', answers };
    const r = renderRN(<MessageBubble chatId="c1" entry={{ ...entry, attachments } as never} />);
    expect(hasText(r.root, 'plan.pdf')).toBe(true);
    expect(hasText(get(r, 'decision-record-title'), 'Ship it?')).toBe(true);
    expect(hasText(get(r, 'decision-record-answer'), 'Yes')).toBe(true);
    expect(hasText(get(r, 'decision-record-note'), 'soon')).toBe(true);
    expect(decisionTurnText(card({ id: 'a', title: 'Ship it?' }), answers, 'soon')).toContain(
      'Ship it?',
    );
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

describe('form card', () => {
  const form = card({
    id: 'f',
    kind: 'form',
    title: 'GP form',
    questions: [
      { kind: 'yesno', question: 'New problem?' },
      { kind: 'choice', question: 'How long?', options: ['A week', 'A month'] },
      { kind: 'choice', question: 'Symptoms?', options: ['Rash', 'Sneezing'], multi: true },
      { kind: 'number', question: 'How bad?' },
      { kind: 'text', question: 'Anything else?' },
    ],
  });
  const question = (r: R, i: number) => findAllHost(r.root, byTestId('form-question'))[i]!;
  const pill = (r: R, i: number, label: string): void =>
    act(() =>
      findAllHost(question(r, i), byTestId('form-pill'))
        .find((p) => p.props.accessibilityLabel === label)!
        .props.onPress(),
    );
  const sendOff = (r: R): boolean => get(r, 'decision-send').props.disabled === true;

  it('sends every answer together', async () => {
    seedOpen(form);
    const r = renderRN(<Dock />);
    expect(findAllHost(r.root, byTestId('form-question'))).toHaveLength(5);
    expect(hasText(get(r, 'decision-send'), 'Send answers')).toBe(true);
    expect(sendOff(r)).toBe(true);
    pill(r, 0, 'Yes');
    press(r, 'form-select');
    const option = findAllHost(r.root, byTestId('form-select-option')).find(
      (o) => o.props.accessibilityLabel === 'A month',
    )!;
    act(() => option.props.onPress());
    expect(has(r, 'form-select-sheet')).toBe(false);
    expect(hasText(get(r, 'form-select'), 'A month')).toBe(true);
    pill(r, 2, 'Rash');
    pill(r, 2, 'Sneezing');
    type(r, 'form-number', '6');
    expect(sendOff(r)).toBe(false);
    press(r, 'decision-send');
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({
      decisionId: 'f',
      form: [['Yes'], ['A month'], ['Rash', 'Sneezing'], ['6'], []],
    });
  });

  it('sends with one question answered, the rest blank', async () => {
    seedOpen(form);
    const r = renderRN(<Dock />);
    pill(r, 0, 'No');
    expect(sendOff(r)).toBe(false);
    press(r, 'decision-send');
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({ decisionId: 'f', form: [['No'], [], [], [], []] });
  });

  it('a picked yes/no clears when pressed again', () => {
    seedOpen(form);
    const r = renderRN(<Dock />);
    pill(r, 0, 'Yes');
    pill(r, 0, 'Yes');
    expect(useDeckStore.getState().decks['c1']?.forms['f']?.[0]).toEqual([]);
  });

  it('the record lists each question with its answer, and Not answered for a blank one', () => {
    const text = formatDecisionTurn(form, {
      action: 'answer',
      form: [['No'], ['A week'], ['Rash'], ['2'], []],
    });
    const r = renderRN(<DecisionRecordCard record={parseDecisionTurn(text)!} turnText="T" />);
    expect(hasText(get(r, 'decision-record-kind'), 'Answers')).toBe(true);
    const rows = get(r, 'decision-record-form');
    expect(hasText(rows, 'How long?')).toBe(true);
    expect(hasText(rows, 'A week')).toBe(true);
    expect(hasText(rows, 'Not answered')).toBe(true);
  });
});

describe('DecisionRecordCard', () => {
  it('draws a decision turn as kind + title, answer, edited draft and note', () => {
    const text = formatDecisionTurn(
      { kind: 'yesno', title: 'Send this to Mum?', draft: { label: 'L', text: 'old' } },
      { action: 'answer', picks: ['Send'], draft: 'new', note: 'soon' },
    );
    const r = renderRN(<DecisionRecordCard record={parseDecisionTurn(text)!} turnText="T" />);
    expect(hasText(get(r, 'decision-record-kind'), 'Decision')).toBe(true);
    expect(hasText(get(r, 'decision-record-title'), 'Send this to Mum?')).toBe(true);
    expect(hasText(get(r, 'decision-record-draft'), 'new')).toBe(true);
    expect(hasText(get(r, 'decision-record-note'), 'soon')).toBe(true);
  });

  it('draws a tick turn as the item and what is left', () => {
    const record = parseDecisionTurn('[Ticked] Buy paper\n1 left on: To do')!;
    const r = renderRN(<DecisionRecordCard record={record} turnText="T" />);
    expect(hasText(get(r, 'decision-record-kind'), 'Ticked')).toBe(true);
    expect(hasText(get(r, 'decision-record-answer'), '1 left on: To do')).toBe(true);
  });

  it('draws an answer turn with its reply', () => {
    const record = parseDecisionTurn(
      formatDecisionTurn({ kind: 'answer', title: 'Build done' }, { action: 'answer', note: 'ta' }),
    )!;
    const r = renderRN(<DecisionRecordCard record={record} turnText="T" />);
    expect(hasText(get(r, 'decision-record-note'), 'Reply: ta')).toBe(true);
    expect(has(r, 'decision-record-answer')).toBe(false);
  });
});
