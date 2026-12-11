// The Sort menu (spec/14 § Lifecycle views): the keys the view offers and a
// direction for the one in force. Relevance is not a choice: a search is
// ranked unless the user picks a key.
import type { JSX } from 'react';
import {
  SORT_FIELDS,
  sortOfView,
  type ChatQuery,
  type ChatSortKey,
  type ViewKind,
  SECTION_VIEWS,
} from '@patch/wire';
import { QueryMenu } from './QueryMenu.js';

export function sortLabel(kind: ViewKind, q: ChatQuery): string {
  const sort = sortOfView(kind, q);
  if (sort.by === 'relevance') return 'Relevance';
  const f = SORT_FIELDS[sort.by];
  return `${f.label}, ${f.dirLabels[sort.dir].toLowerCase()}`;
}

export function SortMenu({
  kind,
  query,
  onChange,
}: {
  kind: ViewKind;
  query: ChatQuery;
  onChange: (q: ChatQuery) => void;
}): JSX.Element {
  const current = sortOfView(kind, query);
  const choose = (by: Exclude<ChatSortKey, 'relevance'>, dir: 'asc' | 'desc'): void =>
    onChange({ ...query, sort: { by, dir } });
  return (
    <QueryMenu label={sortLabel(kind, query)} testId="cq-sort">
      {() => (
        <>
          {SECTION_VIEWS[kind].sorts.map((by) => (
            <button
              key={by}
              type="button"
              className={`cq-item${current.by === by ? ' selected' : ''}`}
              data-testid={`cq-sort-${by}`}
              onClick={() => choose(by, SORT_FIELDS[by].firstDir)}
            >
              {SORT_FIELDS[by].label}
            </button>
          ))}
          {current.by === 'relevance' ? null : (
            <div className="cq-foot" role="radiogroup" aria-label="Direction">
              {(['desc', 'asc'] as const).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  role="radio"
                  aria-checked={current.dir === dir}
                  className={`cq-link${current.dir === dir ? ' selected' : ''}`}
                  data-testid={`cq-dir-${dir}`}
                  onClick={() => choose(current.by as Exclude<ChatSortKey, 'relevance'>, dir)}
                >
                  {SORT_FIELDS[current.by as Exclude<ChatSortKey, 'relevance'>].dirLabels[dir]}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </QueryMenu>
  );
}
