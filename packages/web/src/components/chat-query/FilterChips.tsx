// What the query is filtered by, one removable chip each (spec/14 § Lifecycle views).
import type { JSX } from 'react';
import { activeFilters, withoutFilter, type ChatQuery } from '@patch/wire';
import { CloseIcon } from '../icons.js';
import { useOptionLabels } from './FilterMenu.js';

export function FilterChips({
  query,
  onChange,
}: {
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
}): JSX.Element | null {
  const label = useOptionLabels();
  const chips = activeFilters(query, Date.now(), label);
  if (chips.length === 0) return null;
  return (
    <div className="cq-chips" data-testid="cq-chips">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          className="tag tag-accent"
          data-testid={`cq-chip-${c.key}`}
          aria-label={`Remove ${c.label} filter`}
          onClick={() => onChange(withoutFilter(query, c.key))}
        >
          <span>
            {c.label}: {c.value}
          </span>
          <CloseIcon size={12} />
        </button>
      ))}
    </div>
  );
}
