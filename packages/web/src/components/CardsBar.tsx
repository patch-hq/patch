// CardsBar — the glance cards Patch is holding (spec/16 § Glance cards), in
// flow under the timers. Tapping the cross dismisses a card everywhere.

import type { JSX } from 'react';
import { X } from 'lucide-react';
import { useCardsStore } from '../stores/cardsStore.js';

export function CardsBar(): JSX.Element | null {
  const cards = useCardsStore((s) => s.cards);
  const dismiss = useCardsStore((s) => s.dismiss);
  if (cards.length === 0) return null;
  return (
    <div className="cards-bar" data-testid="cards-bar" role="status">
      {cards.map((c) => (
        <div key={c.id} className="card-row" data-testid="card-row">
          <span className="card-text">{c.text}</span>
          {c.detail !== undefined && <span className="card-detail">{c.detail}</span>}
          <button
            type="button"
            className="timer-btn"
            data-testid="card-dismiss"
            aria-label={`Dismiss ${c.text}`}
            onClick={() => void dismiss(c.id)}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}
