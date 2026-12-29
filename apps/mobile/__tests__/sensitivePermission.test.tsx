// A sensitive action's card on the phone (spec/10 § Callers): what it says, its answers, and how it ended.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SensitiveCard } from '@patch/wire';
import {
  answerPermission,
  setAnswering,
  useCheckStore,
  useChatStore,
  type ChatEventEntry,
} from '@patch/client';
import { PermissionItem } from '../src/components/chat/timeline/PermissionCards';
import { __setWindowDimensions } from './stubs/react-native';
import {
  actSync,
  byTestId,
  findAllHost,
  findHost,
  hasText,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';

vi.mock('@patch/client', async (load) => ({
  ...(await load<typeof import('@patch/client')>()),
  answerPermission: vi.fn(),
}));

const QUOTE = 'Sweep every open PR\n'.repeat(1000);
const CARD: SensitiveCard = {
  actionId: 'job.create-hidden',
  area: 'jobs',
  title: 'Create a job whose chats are hidden',
  details: [
    { label: 'Job', value: '1. Approve', kind: 'text' },
    { label: 'Folder', value: '~/‹U+202E›projects', kind: 'path' },
    { label: 'Does', value: QUOTE, kind: 'quote' },
  ],
  canAlways: true,
};

const show = (card: SensitiveCard = CARD, over: Partial<ChatEventEntry> = {}) =>
  renderRN(
    <PermissionItem
      chatId="c1"
      entry={
        {
          key: 'p',
          seq: 1,
          kind: 'permission',
          tool: card.title,
          requestId: 'r1',
          permissionSensitive: card,
          ...over,
        } as ChatEventEntry
      }
    />,
  ).root;

beforeEach(() => {
  useCheckStore.setState({ answering: {}, join: null, notice: null });
  vi.mocked(answerPermission).mockClear();
  useChatStore.getState()._reset();
});

describe('a sensitive action’s card (phone)', () => {
  it.each([
    ['approve', '1. Approve'],
    ['approve_with_session_allow', '2. Always allow jobs in this chat'],
    ['deny', '3. Deny'],
  ])('answers %s from its row, with no second step', (answer, label) => {
    const row = findHost(show(), byTestId(`sensitive-${answer}`));
    expect(textOf(row)).toBe(label);
    row.props['onPress']();
    expect(answerPermission).toHaveBeenCalledOnce();
    expect(answerPermission).toHaveBeenCalledWith(
      { chatId: 'c1', requestId: 'r1', what: CARD.title },
      answer,
    );
  });

  it('has no Always row for a mint', () => {
    const root = show({ ...CARD, canAlways: false });
    expect(queryHost(root, byTestId('sensitive-approve_with_session_allow'))).toBeNull();
    expect(textOf(findHost(root, byTestId('sensitive-deny')))).toBe('2. Deny');
  });

  it('keeps every value, whole, inside the scrolling details and out of the answers', () => {
    const root = show({ ...CARD, askedBy: 'Reviewer' });
    const details = findHost(root, byTestId('card-details'));
    expect(textOf(details)).toContain('Reviewer');
    expect(textOf(findHost(details, byTestId('card-quote')))).toBe(QUOTE);
    expect(findAllHost(details, (i) => i.type === 'Pressable')).toHaveLength(0);
    expect(textOf(findHost(root, byTestId('sensitive-title')))).toBe(CARD.title);
  });

  it.each([
    [1000, 420],
    [740, 280],
    [500, 96],
  ])(
    'on a screen %i high the values take at most %i, so the title and answers fit',
    (height, most) => {
      __setWindowDimensions({ height });
      const details = findHost(show(), byTestId('card-details'));
      expect(details.props['style']).toEqual({ maxHeight: most });
    },
  );

  it('shows one arrow while anything is unread: the quote on screen, else on down, else back up', () => {
    const root = show();
    const arrows = () =>
      ['card-quote-more', 'card-details-more', 'card-details-back'].filter((id) =>
        queryHost(root, byTestId(id)),
      );
    const fire = (id: string, event: string, ...args: unknown[]) =>
      actSync(() => findHost(root, byTestId(id)).props[event](...args));
    const layout = (l: object) => ({ nativeEvent: { layout: l } });
    const scrolledTo = (y: number) => ({ nativeEvent: { contentOffset: { y } } });
    expect(arrows()).toEqual([]);

    fire('card-details', 'onLayout', layout({ height: 300 }));
    fire('card-details', 'onContentSizeChange', 300, 900);
    fire('card-quote-row', 'onLayout', layout({ y: 40, height: 220 }));
    fire('card-quote', 'onLayout', layout({ height: 200 }));
    fire('card-quote', 'onContentSizeChange', 300, 5000);
    expect(arrows()).toEqual(['card-quote-more']);

    fire('card-details', 'onScroll', scrolledTo(400));
    expect(arrows()).toEqual(['card-details-more']);

    fire('card-details', 'onScroll', scrolledTo(600));
    expect(arrows()).toEqual(['card-details-back']);
    expect(findHost(root, byTestId('card-details-back')).props['accessibilityLabel']).toBe(
      'Scroll up to does',
    );

    fire('card-details', 'onScroll', scrolledTo(0));
    fire('card-quote', 'onScroll', scrolledTo(4800));
    expect(arrows()).toEqual(['card-details-more']);

    fire('card-details', 'onScroll', scrolledTo(600));
    expect(arrows()).toEqual([]);
  });

  it('gives every label the width of the widest', () => {
    const root = show();
    const labels = () => findAllHost(root, byTestId('card-label'));
    [30, 64].forEach((width, i) =>
      actSync(() => labels()[i]!.props['onLayout']({ nativeEvent: { layout: { width } } })),
    );
    expect(labels().map((l) => l.props['style'].minWidth)).toEqual([64, 64]);
  });

  it('shows how it ended, with no answers left', () => {
    const root = show(CARD, { permissionResolved: 'deny' });
    expect(hasText(root, 'Denied')).toBe(true);
    expect(queryHost(root, byTestId('sensitive-approve'))).toBeNull();
  });
});

describe('a sensitive action’s device check (phone)', () => {
  const rowsHeld = (root: ReturnType<typeof show>) =>
    ['approve', 'approve_with_session_allow'].map(
      (a) => findHost(root, byTestId(`sensitive-${a}`)).props['onPress'],
    );

  it('shows nothing of the check until there is something to say', () => {
    expect(queryHost(show(), byTestId('sensitive-check'))).toBeNull();
  });

  it.each(['checking', 'sent'] as const)(
    'holds the approvals while it is %s, never Deny',
    (state) => {
      actSync(() => setAnswering('r1', state));
      const root = show();
      expect(rowsHeld(root)).toEqual([undefined, undefined]);
      expect(typeof findHost(root, byTestId('sensitive-deny')).props['onPress']).toBe('function');
      expect(queryHost(root, byTestId('sensitive-check'))).toBeNull();
    },
  );

  it('says why it stopped, and lets it be pressed again', () => {
    actSync(() => setAnswering('r1', 'cancelled'));
    const root = show();
    expect(textOf(findHost(root, byTestId('sensitive-check')))).toBe(
      'Not approved: the check was cancelled',
    );
    expect(rowsHeld(root).every((f) => typeof f === 'function')).toBe(true);
  });

  it('says why the server refused it, and lets it be pressed again', () => {
    actSync(() => setAnswering('r1', { refused: 'Not approved: the check did not hold.' }));
    const root = show();
    expect(textOf(findHost(root, byTestId('sensitive-check')))).toBe(
      'Not approved: the check did not hold.',
    );
    expect(rowsHeld(root).every((f) => typeof f === 'function')).toBe(true);
  });

  it('says Android removed the key, on the card, with how to recover', () => {
    actSync(() => setAnswering('r1', 'invalidated'));
    expect(textOf(findHost(show(), byTestId('sensitive-check')))).toBe(
      "Android reset this phone's check. Revoke this phone in Linked devices on another device, then pair it again.",
    );
  });

  it('says this device is waiting to be allowed, then what became of it', () => {
    actSync(() => useCheckStore.setState({ join: { phase: 'waiting', id: 'q', expiresAt: 1 } }));
    expect(textOf(findHost(show(), byTestId('sensitive-check')))).toBe(
      'Waiting for another device to allow this one',
    );
    actSync(() => useCheckStore.setState({ join: null, notice: 'Allowed. Approve again.' }));
    expect(textOf(findHost(show(), byTestId('sensitive-check')))).toBe('Allowed. Approve again.');
  });

  it('says it as the wait, not as a stop, while this device’s ask is out', () => {
    actSync(() => {
      setAnswering('r1', 'unknown-device');
      useCheckStore.setState({ join: { phase: 'waiting', id: 'q', expiresAt: 1 } });
    });
    expect(textOf(findHost(show(), byTestId('sensitive-check')))).toBe(
      'Waiting for another device to allow this one',
    );
  });

  it('shows nothing of the check on a card already answered', () => {
    actSync(() => useCheckStore.setState({ join: { phase: 'waiting', id: 'q', expiresAt: 1 } }));
    expect(
      queryHost(show(CARD, { permissionResolved: 'approve' }), byTestId('sensitive-check')),
    ).toBeNull();
  });

  it('shows another card’s check on that card only', () => {
    actSync(() => setAnswering('other', 'failed'));
    expect(queryHost(show(), byTestId('sensitive-check'))).toBeNull();
  });
});
