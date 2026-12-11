import type { JSX } from 'react';
import type { ChatSearchFilter, ChatSearchResponse } from '@patch/wire';
import { SEARCH_FILTERS } from '../../lib/chatSearch.js';

/** One chip per filter group with its match count; pressing one leaves that group out. */
export function SearchFilterChips({
  counts,
  exclude,
  onToggle,
}: {
  counts: ChatSearchResponse['counts'] | null;
  exclude: readonly ChatSearchFilter[];
  onToggle: (filter: ChatSearchFilter) => void;
}): JSX.Element {
  return (
    <div className="sr-filters" data-testid="chat-search-filters">
      {SEARCH_FILTERS.map(({ filter, label }) => {
        const on = !exclude.includes(filter);
        return (
          <button
            key={filter}
            type="button"
            className={`sr-chip${on ? ' on' : ''}`}
            data-testid={`chat-search-chip-${filter}`}
            aria-pressed={on}
            onClick={() => onToggle(filter)}
          >
            {label}
            {counts !== null ? <span className="n">{counts[filter]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
