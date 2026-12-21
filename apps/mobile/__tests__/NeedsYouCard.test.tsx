// spec/04 § Current status — the standing "Needs you" card above the composer.

import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, hasText } from './testUtils/render';
import { api } from '../src/api/rest';
import { useChatStore } from '@patch/client';
import { goalSetFixture } from './testUtils/goalSet';
import { NeedsYouCard } from '../src/components/chat/NeedsYouCard';
import { mockClientApi } from './testUtils/mockClientApi';

mockClientApi({ askDone: vi.fn().mockResolvedValue({}), askReject: vi.fn().mockResolvedValue({}) });

function seed(extra: Record<string, unknown> = {}): void {
  useChatStore.getState()._reset();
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
      statusKind: 'question',
      statusDeclared: true,
      statusSummary: 'Six questions',
      statusItems: ['Video or audio only?', 'Which voice model?'],
      ...extra,
    },
  ]);
}

beforeEach(() => vi.clearAllMocks());

describe('NeedsYouCard', () => {
  it('lists what the agent is waiting on, one item per line', () => {
    seed();
    const r = renderRN(<NeedsYouCard chatId="c1" />);
    const text = findHost(r.root, byTestId('needs-you-text'));
    expect(hasText(text, 'Video or audio only?')).toBe(true);
    expect(hasText(text, 'Which voice model?')).toBe(true);
  });

  it('falls back to the headline when no items are listed', () => {
    seed({ statusItems: undefined });
    const r = renderRN(<NeedsYouCard chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('needs-you-text')), 'Six questions')).toBe(true);
  });

  it('names the goal when a goal item is what needs the user', () => {
    seed({ goalSet: goalSetFixture({ phase: 'needs_you' }) });
    const r = renderRN(<NeedsYouCard chatId="c1" />);
    expect(hasText(findHost(r.root, byTestId('needs-you-card')), 'Goal: Ship it')).toBe(true);
  });

  it('is absent unless the agent declared a question', () => {
    seed({ statusDeclared: false });
    expect(
      queryHost(renderRN(<NeedsYouCard chatId="c1" />).root, byTestId('needs-you-card')),
    ).toBeNull();
    seed({ statusKind: 'report' });
    expect(
      queryHost(renderRN(<NeedsYouCard chatId="c1" />).root, byTestId('needs-you-card')),
    ).toBeNull();
  });

  it('Reject and I’ve done it answer the ask', () => {
    seed();
    const r = renderRN(<NeedsYouCard chatId="c1" />);
    act(() => findHost(r.root, byTestId('needs-you-reject')).props.onPress());
    expect(api.askReject).toHaveBeenCalledWith('c1');
    act(() => findHost(r.root, byTestId('needs-you-done')).props.onPress());
    expect(api.askDone).toHaveBeenCalledWith('c1');
  });
});
