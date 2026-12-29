import type { JSX } from 'react';
import {
  SEARCH_SORTS,
  type ChatSearchFilter,
  type ChatSearchResponse,
  type SortOrder,
} from '@patch/wire';
import { SEARCH_FILTERS } from '@patch/client';
import { SortMenu } from '../chat-query/SortMenu.js';

/** One chip per filter group with its match count; pressing one leaves that group out. The order of the results sits at the end. */
export function SearchFilterChips({
  counts,
  exclude,
  onToggle,
  sort,
  onSort,
}: {
  counts: ChatSearchResponse['counts'] | null;
  exclude: readonly ChatSearchFilter[];
  onToggle: (filter: ChatSearchFilter) => void;
  sort: SortOrder;
  onSort: (sort: SortOrder) => void;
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
      <div className="sr-sort">
        <SortMenu sorts={SEARCH_SORTS} sort={sort} onChange={onSort} align="end" />
      </div>
    </div>
  );
}
