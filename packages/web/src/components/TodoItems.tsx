// A to-do card's items (spec/14 § Decision cards): each is ticked on its own and the agent hears it at once.

import type { JSX } from 'react';
import type { DecisionView } from '@patch/wire';
import { ActionText } from './ActionText.js';

export function TodoItems({
  items,
  ticking,
  onTick,
}: {
  items: NonNullable<DecisionView['items']>;
  /** Items ticked here that the host has not yet confirmed. */
  ticking: ReadonlySet<string>;
  onTick(itemId: string): void;
}): JSX.Element {
  return (
    <ul className="dc-tasks" data-testid="decision-items">
      {items.map((item) => {
        const done = item.done || ticking.has(item.id);
        return (
          <li key={item.id} className={done ? 'done' : undefined} data-testid="decision-item">
            <button
              type="button"
              role="checkbox"
              aria-checked={done}
              aria-label={item.text}
              className="dc-cb"
              data-testid="decision-item-tick"
              disabled={done}
              onClick={() => onTick(item.id)}
            />
            <span className="dc-task-text">
              <ActionText text={item.text} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
