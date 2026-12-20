// The phone's cards bar (spec/16 § Glance cards): fed by `cards.changed`, and
// the cross dismisses a card through the shared route.

import { useCardsStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderRN, queryHost, findHost, byTestId, actSync } from './testUtils/render';
import { CardsBar } from '../src/components/CardsBar';
import { mockClientApi } from './testUtils/mockClientApi';

const apiMocks = vi.hoisted(() => ({
  dismissCard: vi.fn(async (): Promise<unknown> => ({ ok: true })),
}));
mockClientApi(apiMocks);

describe('CardsBar (phone)', () => {
  beforeEach(() => {
    useCardsStore.setState({ cards: [] });
    apiMocks.dismissCard.mockClear();
  });

  it('renders nothing with no cards', () => {
    const r = renderRN(<CardsBar />);
    expect(queryHost(r.root, byTestId('cards-bar'))).toBeNull();
  });

  it('shows a card and dismisses it by id', () => {
    useCardsStore.setState({ cards: [{ id: 'c1', text: 'Bins out tonight' }] });
    const r = renderRN(<CardsBar />);
    expect(findHost(r.root, byTestId('card-row'))).toBeTruthy();
    actSync(() => {
      (findHost(r.root, byTestId('card-dismiss')).props.onPress as () => void)();
    });
    expect(apiMocks.dismissCard).toHaveBeenCalledWith('c1');
  });
});
