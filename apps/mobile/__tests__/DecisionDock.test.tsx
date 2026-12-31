// spec/09 § `patch_decide`, spec/15 § Decision cards — the dock above the composer: folded to a line, open on one
// card, and the composer as the one field that answers it.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  byLabel,
  byTestId,
  byType,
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
import {
  outbox,
  shownCards,
  useChatStore,
  useComposerDraftStore,
  useDeckStore,
  usePresenceStore,
} from '@patch/client';
import type { DecisionView, WireEvent } from '@patch/wire';
import { laneOf } from '@patch/outbox';
import { useUiStore } from '../src/stores/uiStore';
import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';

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
vi.mock('../src/components/chat/timeline/ServedImage', () => ({
  ServedImage: (p: { url: string }) => <img data-url={p.url} />,
}));

import { ComposerArea } from '../src/components/chat/ComposerArea';

const card = (extra: Partial<DecisionView> & { id: string }): DecisionView => ({
  kind: 'yesno',
  title: `Title ${extra.id}`,
  createdAt: 1,
  ...extra,
});

function seed(decisions: DecisionView[]): void {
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
  // What a `chat.state` does on arrival.
  useDeckStore.getState().received('c1', shownCards('c1'), false);
}

let sent: Extract<WireEvent, { type: 'chat.input' }>[] = [];
let clock = 1_000;
const tick = (ms = 500): void => {
  clock += ms;
};

const Dock = (): React.ReactElement => <ComposerArea chatId="c1" folder="/p" agents={[]} />;
const has = (r: ReturnType<typeof renderRN>, id: string): boolean =>
  queryHost(r.root, byTestId(id)) !== null;
const press = (r: ReturnType<typeof renderRN>, id: string): void =>
  act(() => findHost(r.root, byTestId(id)).props.onPress());
const typeInto = (r: ReturnType<typeof renderRN>, text: string): void => {
  act(() => findHost(r.root, byType('TextInput')).props.onChangeText(text));
  update(r, <Dock />);
};
const placeholder = (r: ReturnType<typeof renderRN>): unknown =>
  findHost(r.root, byType('TextInput')).props.placeholder;
const optionRows = (r: ReturnType<typeof renderRN>) =>
  r.root.findAll((i) => i.props.testID === 'decision-option' && typeof i.type === 'string');
const open = (r: ReturnType<typeof renderRN>): void => {
  press(r, 'decision-fold-line');
  tick();
};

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
  useComposerAttachmentStore.setState({ byKey: {} });
  useUiStore.setState({ errors: [] });
  clock = 1_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  sent = [];
  const ws = getWs();
  vi.spyOn(ws, 'send').mockImplementation((event) => {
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

describe('the dock, folded', () => {
  it('is absent with no open cards, and the composer is the ordinary message box', () => {
    seed([]);
    const r = renderRN(<Dock />);
    expect(has(r, 'decision-fold-line')).toBe(false);
    expect(placeholder(r)).toBe('Message');
  });

  it('arrives folded: one line naming the card and how many, reading as a button to a screen reader', () => {
    seed([card({ id: 'a' }), card({ id: 'b' })]);
    const r = renderRN(<Dock />);
    const line = findHost(r.root, byTestId('decision-fold-line'));
    expect(line.props.accessibilityRole).toBe('button');
    expect(line.props.accessibilityLabel).toBe('Needs you: Title a. 2 cards open.');
    expect(hasText(line, 'Title a')).toBe(true);
    expect(has(r, 'decision-card')).toBe(false);
    expect(placeholder(r)).toBe('Message');
  });

  it('a card arriving never opens it', () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<Dock />);
    act(() => {
      useChatStore.getState().hydrate([
        {
          ...useChatStore.getState().chats['c1']!,
          decisions: [card({ id: 'a' }), card({ id: 'b' })],
        },
      ]);
    });
    expect(has(r, 'decision-card')).toBe(false);
    expect(has(r, 'decision-fold-line')).toBe(true);
  });
});

describe('the dock, open', () => {
  it('opens on a tap and the composer takes its one-row form, asking for the answer', () => {
    seed([card({ id: 'a', context: 'Because.' })]);
    const r = renderRN(<Dock />);
    press(r, 'decision-fold-line');
    expect(has(r, 'decision-card')).toBe(true);
    expect(placeholder(r)).toBe('Type another answer');
    expect(has(r, 'composer-actions-row')).toBe(false);
    press(r, 'decision-fold');
    expect(has(r, 'decision-card')).toBe(false);
    expect(placeholder(r)).toBe('Message');
  });

  it('asks for the kind’s own words', () => {
    seed([card({ id: 'a', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    expect(placeholder(r)).toBe('Type an answer');
  });

  it('the position lists every card and jumps to the one picked', () => {
    seed([card({ id: 'a' }), card({ id: 'b' }), card({ id: 'c' })]);
    const r = renderRN(<Dock />);
    open(r);
    press(r, 'decision-position');
    const rows = findAllHost(r.root, byTestId('decision-jump-option'));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.props['accessibilityState'].selected).toBe(true);
    expect(hasText(rows[2]!, '3. Title c')).toBe(true);
    act(() => rows[2]!.props['onPress']());
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title c')).toBe(true);
    expect(hasText(findHost(r.root, byTestId('decision-position')), '3 of 3')).toBe(true);
  });

  it('steps between cards and says where it stands', () => {
    seed([card({ id: 'a' }), card({ id: 'b' })]);
    const r = renderRN(<Dock />);
    open(r);
    expect(hasText(findHost(r.root, byTestId('decision-position')), '1 of 2')).toBe(true);
    press(r, 'decision-next');
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title b')).toBe(true);
    expect(findHost(r.root, byTestId('decision-next')).props.disabled).toBe(true);
  });

  it('opens on the card a notification names', () => {
    seed([card({ id: 'a' }), card({ id: 'b' })]);
    useDeckStore.getState().openCard('c1', 'b');
    const r = renderRN(<Dock />);
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title b')).toBe(true);
  });

  it('a draft’s edit shows as Edited, and an emptied one cannot be approved', () => {
    seed([card({ id: 'a', draft: { label: 'Reply', text: 'Hello' } })]);
    const r = renderRN(<Dock />);
    open(r);
    press(r, 'decision-draft-edit');
    act(() => findHost(r.root, byTestId('decision-draft-input')).props.onChangeText(''));
    expect(hasText(findHost(r.root, byTestId('decision-error')), 'The draft is empty.')).toBe(true);
    expect(findHost(r.root, byTestId('decision-yes')).props.disabled).toBe(true);
    act(() => findHost(r.root, byTestId('decision-draft-input')).props.onChangeText('Hi'));
    expect(hasText(findHost(r.root, byTestId('decision-draft')), 'Edited')).toBe(true);
    expect(has(r, 'decision-error')).toBe(false);
  });
});

describe('answering', () => {
  it('a button sends what is typed with it, as one message naming the card, and the card goes at once', async () => {
    seed([card({ id: 'a', labels: ['Approve', 'Reject'] }), card({ id: 'b' })]);
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'carefully');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      message: 'carefully',
      answers: { decisionId: 'a', picks: ['Approve'] },
    });
    expect(api.settleDecision).not.toHaveBeenCalled();
    update(r, <Dock />);
    expect(findHost(r.root, byType('TextInput')).props.value).toBe('');
    expect(hasText(findHost(r.root, byTestId('decision-title')), 'Title b')).toBe(true);
  });

  it('the composer’s own Send answers with the text alone', async () => {
    seed([card({ id: 'a', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    expect(findHost(r.root, byLabel('Send message')).props.disabled).toBe(true);
    typeInto(r, 'the blue one');
    findHost(r.root, byLabel('Send message')).props.onPress();
    await flushMicrotasks();
    expect(sent[0]).toMatchObject({ message: 'the blue one', answers: { decisionId: 'a' } });
  });

  it('a tap on the card the moment it appears is not an answer, and neither is a second tap', async () => {
    seed([card({ id: 'a' }), card({ id: 'b' })]);
    const r = renderRN(<Dock />);
    press(r, 'decision-fold-line');
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent).toHaveLength(0);
    tick();
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
    // The next card is in place under the finger: a double tap does not answer it.
    update(r, <Dock />);
    press(r, 'decision-yes');
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
  });

  it('an answer pressed twice before the card leaves is sent once', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'x');
    const yes = findHost(r.root, byTestId('decision-yes'));
    act(() => {
      yes.props.onPress();
      yes.props.onPress();
    });
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
  });

  it('a single choice sends the option picked; a multi choice sends the ticks with Send', async () => {
    seed([card({ id: 'a', kind: 'choice', options: ['x', 'y'] })]);
    const r = renderRN(<Dock />);
    open(r);
    act(() => optionRows(r)[0]!.props.onPress());
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({ decisionId: 'a', picks: ['x'] });
  });

  it('multi: Send is off until something is ticked, then sends every tick', async () => {
    seed([card({ id: 'm', kind: 'choice', multi: true, options: ['x', 'y', 'z'] })]);
    const r = renderRN(<Dock />);
    open(r);
    expect(findHost(r.root, byTestId('decision-send')).props.disabled).toBe(true);
    act(() => optionRows(r)[0]!.props.onPress());
    act(() => optionRows(r)[2]!.props.onPress());
    press(r, 'decision-send');
    await flushMicrotasks();
    expect(sent[0]?.answers).toEqual({ decisionId: 'm', picks: ['x', 'z'] });
  });

  it('Got it with nothing typed settles the card with no message; typed, it sends the reply', async () => {
    seed([card({ id: 'a', kind: 'answer' })]);
    const r = renderRN(<Dock />);
    open(r);
    press(r, 'decision-got-it');
    await flushMicrotasks();
    expect(api.settleDecision).toHaveBeenCalledWith('c1', 'a', { action: 'answer' });
    expect(sent).toHaveLength(0);
    typeInto(r, 'thanks');
    tick();
    press(r, 'decision-got-it');
    await flushMicrotasks();
    expect(sent[0]).toMatchObject({ message: 'thanks', answers: { decisionId: 'a' } });
  });

  it('Nothing to add answers a text card while the composer is empty', async () => {
    seed([card({ id: 't', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    tick();
    expect(findHost(r.root, byTestId('decision-nothing')).props.disabled).toBe(false);
    press(r, 'decision-nothing');
    await flushMicrotasks();
    expect(sent[0]).toMatchObject({ message: 'Nothing to add', answers: { decisionId: 't' } });
  });

  it('Nothing to add is off once words are typed, so they cannot answer the next card', () => {
    seed([card({ id: 't', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'half a thought');
    expect(findHost(r.root, byTestId('decision-nothing')).props.disabled).toBe(true);
    typeInto(r, '');
    expect(findHost(r.root, byTestId('decision-nothing')).props.disabled).toBe(false);
  });

  it('Nothing to add is off while a file is attached', () => {
    seed([card({ id: 't', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    act(() =>
      useComposerAttachmentStore.setState({
        byKey: {
          c1: [
            {
              key: 'doc-1',
              name: 'notes.pdf',
              mimeType: 'application/pdf',
              kind: 'file',
              file: {
                uri: 'file:///cache/notes.pdf',
                name: 'notes.pdf',
                mimeType: 'application/pdf',
              },
              status: 'uploaded',
            },
          ],
        },
      } as never),
    );
    expect(findHost(r.root, byTestId('decision-nothing')).props.disabled).toBe(true);
  });

  it('words too long to send turn Send off and say why', () => {
    seed([card({ id: 'a', kind: 'text' })]);
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'x'.repeat(4_001));
    expect(findHost(r.root, byLabel('Send message')).props.disabled).toBe(true);
    expect(has(r, 'composer-answer-problem')).toBe(true);
  });

  it('with the card folded, the composer sends an ordinary message', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<Dock />);
    typeInto(r, 'something else');
    findHost(r.root, byLabel('Send message')).props.onPress();
    await flushMicrotasks();
    expect(sent[0]?.message).toBe('something else');
    expect(sent[0]?.answers).toBeUndefined();
  });

  it('an answer that did not go brings the card back', async () => {
    seed([card({ id: 'a' })]);
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'x');
    vi.mocked(getWs().send).mockImplementation(() => undefined);
    press(r, 'decision-yes');
    await flushMicrotasks();
    update(r, <Dock />);
    expect(has(r, 'decision-card') || has(r, 'decision-fold-line')).toBe(false);
    const entry = outbox.list()[0]!;
    act(() => outbox.refuse(laneOf(entry), entry.localId, 'Refused', 'The card is gone'));
    update(r, <Dock />);
    expect(has(r, 'decision-card') || has(r, 'decision-fold-line')).toBe(true);
  });

  it('an answer a server is too old to take is kept as not sent, and the card is back', async () => {
    seed([card({ id: 'a' })]);
    usePresenceStore.setState({ serverProtocol: 28 });
    const r = renderRN(<Dock />);
    open(r);
    typeInto(r, 'carefully');
    press(r, 'decision-yes');
    await flushMicrotasks();
    usePresenceStore.setState({ serverProtocol: null });
    update(r, <Dock />);
    expect(sent).toEqual([]);
    expect(outbox.turns()).toMatchObject([
      { text: 'carefully', failure: { message: 'Patch server needs updating' } },
    ]);
    expect(has(r, 'decision-card') || has(r, 'decision-fold-line')).toBe(true);
  });
});
