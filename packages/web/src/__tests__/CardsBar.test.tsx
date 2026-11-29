// CardsBar — the glance cards Patch holds, dismissed through the shared route.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { CardsBar } from '../components/CardsBar.js';
import { useCardsStore } from '../stores/cardsStore.js';
import { api } from '../api/rest.js';

describe('CardsBar', () => {
  beforeEach(() => useCardsStore.setState({ cards: [] }));

  it('renders nothing with no cards', () => {
    const { container } = render(<CardsBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each card with its detail and dismisses one through the API', () => {
    useCardsStore.setState({
      cards: [
        { id: 'c1', text: 'Bins out tonight', detail: 'Green bin too' },
        { id: 'c2', text: 'Post the form' },
      ],
    });
    render(<CardsBar />);
    expect(screen.getAllByTestId('card-row')).toHaveLength(2);
    expect(screen.getByText('Green bin too')).toBeTruthy();
    const spy = vi.spyOn(api, 'dismissCard').mockResolvedValue({ ok: true });
    fireEvent.click(screen.getAllByTestId('card-dismiss')[0]!);
    expect(spy).toHaveBeenCalledWith('c1');
    // The server's cards.changed is what removes it, never the click itself.
    expect(screen.getAllByTestId('card-row')).toHaveLength(2);
    act(() => useCardsStore.getState().apply([]));
    expect(screen.queryByTestId('cards-bar')).toBeNull();
  });
});
