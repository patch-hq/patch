// A sensitive action's card on the phone (spec/10 § Callers): what it says, its answers, and how it ended.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SensitiveCard } from '@patch/wire';
import { answerPermission, useChatStore, type ChatEventEntry } from '@patch/client';
import { PermissionItem } from '../src/components/chat/timeline/PermissionCards';
import { __setWindowDimensions } from './stubs/react-native';
import {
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
    expect(answerPermission).toHaveBeenCalledWith({ chatId: 'c1', requestId: 'r1' }, answer);
  });

  it('has no Always row for a mint', () => {
    const root = show({ ...CARD, canAlways: false });
    expect(queryHost(root, byTestId('sensitive-approve_with_session_allow'))).toBeNull();
    expect(textOf(findHost(root, byTestId('sensitive-deny')))).toBe('2. Deny');
  });

  it('keeps every value, whole, inside the scrolling details and out of the answers', () => {
    const root = show({ ...CARD, askedBy: 'Reviewer' });
    const details = findHost(root, byTestId('sensitive-details'));
    expect(textOf(details)).toContain('Reviewer');
    expect(textOf(findHost(details, byTestId('sensitive-quote')))).toBe(QUOTE);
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
      const details = findHost(show(), byTestId('sensitive-details'));
      expect(details.props['style']).toEqual({ maxHeight: most });
    },
  );

  it('shows a way down while there is more to read, and none at the end', () => {
    const root = show();
    const quote = findHost(root, byTestId('sensitive-quote'));
    expect(queryHost(root, byTestId('sensitive-quote-more'))).toBeNull();
    quote.props['onLayout']({ nativeEvent: { layout: { height: 200 } } });
    quote.props['onContentSizeChange'](300, 5000);
    expect(queryHost(root, byTestId('sensitive-quote-more'))).not.toBeNull();
    quote.props['onScroll']({ nativeEvent: { contentOffset: { y: 4800 } } });
    expect(queryHost(root, byTestId('sensitive-quote-more'))).toBeNull();
  });

  it('shows how it ended, with no answers left', () => {
    const root = show(CARD, { permissionResolved: 'deny' });
    expect(hasText(root, 'Denied')).toBe(true);
    expect(queryHost(root, byTestId('sensitive-approve'))).toBeNull();
  });
});
