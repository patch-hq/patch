// The Sort menu: the keys on offer and a direction for the one in force. A
// lifecycle view and the chat search each say which keys (spec/14 § Lifecycle
// views, § Chat search).
import type { JSX } from 'react';
import { SORT_FIELDS, sortLabel, type ChatSortKey, type SortOrder } from '@patch/wire';
import { QueryMenu } from './QueryMenu.js';

export function SortMenu({
  sorts,
  sort,
  onChange,
  align,
}: {
  sorts: readonly ChatSortKey[];
  sort: SortOrder;
  onChange: (sort: SortOrder) => void;
  /** Which edge of the button the menu lines up with. */
  align?: 'start' | 'end';
}): JSX.Element {
  const { dirLabels } = SORT_FIELDS[sort.by];
  return (
    <QueryMenu label={sortLabel(sort)} testId="cq-sort" align={align}>
      {() => (
        <>
          {sorts.map((by) => (
            <button
              key={by}
              type="button"
              className={`cq-item${sort.by === by ? ' selected' : ''}`}
              data-testid={`cq-sort-${by}`}
              onClick={() => onChange({ by, dir: SORT_FIELDS[by].firstDir })}
            >
              {SORT_FIELDS[by].label}
            </button>
          ))}
          {dirLabels === null ? null : (
            <div className="cq-foot" role="radiogroup" aria-label="Direction">
              {(['desc', 'asc'] as const).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  role="radio"
                  aria-checked={sort.dir === dir}
                  className={`cq-link${sort.dir === dir ? ' selected' : ''}`}
                  data-testid={`cq-dir-${dir}`}
                  onClick={() => onChange({ by: sort.by, dir })}
                >
                  {dirLabels[dir]}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </QueryMenu>
  );
}
