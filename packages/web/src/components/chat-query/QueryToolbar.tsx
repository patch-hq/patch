// Search, filter and sort for a lifecycle view, with the filters in force as
// chips and how many chats the query matches (spec/14 § Lifecycle views).
import type { JSX } from 'react';
import { SECTION_VIEWS, sortOfView, type ChatQuery, type ViewKind } from '@patch/wire';
import { FilterChips } from './FilterChips.js';
import { FilterMenu } from './FilterMenu.js';
import { SortMenu } from './SortMenu.js';

export function QueryToolbar({
  kind,
  query,
  total,
  onChange,
}: {
  kind: ViewKind;
  query: ChatQuery;
  total: number | null;
  onChange: (q: ChatQuery) => void;
}): JSX.Element {
  const title = SECTION_VIEWS[kind].title.toLowerCase();
  return (
    <div className="cq-toolbar" data-testid="cq-toolbar">
      <div className="cq-row-controls">
        <input
          type="search"
          className="jobs-search cq-search"
          data-testid="lifecycle-search"
          data-search-input
          placeholder={`Search ${title} chats`}
          aria-label={`Search ${title} chats`}
          value={query.text ?? ''}
          onChange={(e) => {
            const { text: _t, ...rest } = query;
            onChange(e.target.value.trim() === '' ? rest : { ...rest, text: e.target.value });
          }}
        />
        <FilterMenu view={SECTION_VIEWS[kind]} query={query} onChange={onChange} />
        <SortMenu
          sorts={SECTION_VIEWS[kind].sorts}
          sort={sortOfView(kind, query)}
          onChange={(sort) => onChange({ ...query, sort })}
        />
        {total === null ? null : (
          <span className="cq-total" data-testid="cq-total">
            {total.toLocaleString('en-GB')} {total === 1 ? 'chat' : 'chats'}
          </span>
        )}
      </div>
      <FilterChips query={query} onChange={onChange} />
    </div>
  );
}
