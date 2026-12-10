// The ranked, draggable list a provider's accounts are drawn in.
//
// An account list's ORDER is its priority (accountFailover.ts): under the
// priority strategy the first account with credit takes the turn. So the list
// is ranked, and dragging one row above another sends the whole new order to
// the server, which holds the accounts for every host (spec/01 § Settings).
// The order shown is always the committed one — a drag shows its result only
// until the server answers.

import type { JSX, ReactNode } from 'react';
import { useRef, useState } from 'react';

export interface RankedItem {
  id: string;
  render: (handle: ReactNode, rank: number) => ReactNode;
}

/** A row out of the order: drawn after the ranked ones, with no handle or position. */
export interface UnrankedItem {
  id: string;
  render: () => ReactNode;
}

/**
 * A list whose order is the accounts' priority. `onCommit` writes a new order
 * and resolves once the server has answered, whatever it said; the list then
 * shows the committed order. `unranked` rows sit after it and take no part in
 * a drag: an account out of the order has no position (spec/10 § Choosing an
 * account).
 */
export function RankedList({
  items,
  unranked = [],
  testid,
  onCommit,
}: {
  items: RankedItem[];
  unranked?: UnrankedItem[];
  testid: string;
  onCommit: (next: string[]) => Promise<boolean>;
}): JSX.Element {
  const reported = items.map((i) => i.id);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [pending, setPending] = useState<object | null>(null);
  const dragging = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const order = (draft ?? reported).filter((id) => reported.includes(id));
  const byId = new Map(items.map((i) => [i.id, i]));

  function commit(next: string[]): void {
    if (next.join('\n') === reported.join('\n')) {
      setDraft(null);
      return;
    }
    setDraft(next);
    setPending({});
    void onCommit(next).finally(() => {
      setPending(null);
      setDraft(null);
    });
  }

  function move(id: string, to: number): string[] {
    const without = order.filter((x) => x !== id);
    without.splice(Math.max(0, Math.min(to, without.length)), 0, id);
    return without;
  }

  return (
    <div className="set-ranked" data-testid={testid} data-pending={pending ? 'true' : undefined}>
      {order.map((id, index) => {
        const item = byId.get(id);
        if (!item) return null;
        const handle = (
          <button
            type="button"
            className="set-handle"
            aria-label={`Move ${index + 1} of ${order.length}`}
            title="Drag to reorder"
            data-testid={`${testid}-handle-${id}`}
            disabled={pending !== null}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const to = e.key === 'ArrowUp' ? index - 1 : index + 1;
              if (to < 0 || to >= order.length) return;
              commit(move(id, to));
            }}
          >
            ⠿
          </button>
        );
        return (
          <div
            key={id}
            className={`set-ranked-item${draggingId === id ? ' dragging' : ''}`}
            draggable={pending === null}
            data-testid={`${testid}-item-${id}`}
            onDragStart={(e) => {
              dragging.current = id;
              setDraggingId(id);
              e.dataTransfer?.setData('text/plain', id);
              if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              const from = dragging.current;
              if (from === null) return;
              e.preventDefault();
              if (from === id) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const before = e.clientY < rect.top + rect.height / 2;
              const current = draft ?? reported;
              const targetIndex = current.indexOf(id);
              const without = current.filter((x) => x !== from);
              const at = without.indexOf(id) + (before ? 0 : 1);
              without.splice(at, 0, from);
              if (targetIndex !== -1 && without.join('\n') !== current.join('\n'))
                setDraft(without);
            }}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={() => {
              const was = dragging.current;
              dragging.current = null;
              setDraggingId(null);
              if (was === null) return;
              commit(draft ?? reported);
            }}
          >
            {item.render(handle, index + 1)}
          </div>
        );
      })}
      {unranked.map((item) => (
        <div key={item.id} className="set-ranked-item" data-testid={`${testid}-item-${item.id}`}>
          {item.render()}
        </div>
      ))}
    </div>
  );
}
