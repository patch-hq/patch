// "Insert value": the values a prompt (or a "for each" box) can use, in groups with live
// samples. Arrow keys move, Enter inserts, Escape closes, typing narrows the list. What
// is inserted goes through `onPick`; closing hands focus back through `onClose`.

import { useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { Braces } from 'lucide-react';
import type { ValueGroup, ValueItem } from '@patch/client';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { Toggle } from './Toggle.js';

export function InsertValueMenu({
  groups,
  onPick,
  onClose,
  skipOption = true,
  testid,
}: {
  groups: ValueGroup[];
  onPick(item: ValueItem, skipIfEmpty: boolean): void;
  /** The menu closed without a pick: put the cursor back where it was. */
  onClose?(): void;
  /** Offer "Skip the line if it is empty" (a prompt has lines; a key does not). */
  skipOption?: boolean;
  testid: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const [skip, setSkip] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (i) => q === '' || `${i.label} ${i.name} ${i.sample ?? ''}`.toLowerCase().includes(q),
        ),
      }))
      .filter((g) => g.items.length > 0 || (q === '' && g.title.startsWith('Last request')));
  }, [groups, query]);
  const flat = shown.flatMap((g) => g.items);
  const current = Math.min(at, Math.max(flat.length - 1, 0));

  const close = (): void => {
    setOpen(false);
    setQuery('');
    setAt(0);
    onClose?.();
  };
  useDismissOnClickOff(open, [root], () => {
    setOpen(false);
    setQuery('');
  });
  useEffect(() => {
    if (open) menu.current?.focus();
  }, [open]);
  useEffect(() => {
    menu.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [current, open]);

  const pick = (item: ValueItem): void => {
    setOpen(false);
    setQuery('');
    setAt(0);
    onPick(item, skipOption && skip);
  };

  const onKey = (e: KeyboardEvent): void => {
    // Nothing typed here may reach the form: Enter would save it.
    e.stopPropagation();
    if (e.target !== e.currentTarget) {
      // The "skip" switch keeps its own keys; only leaving is shared.
      if (e.key === 'Escape') close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (flat.length === 0) return;
      setAt((current + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) % flat.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = flat[current];
      if (item) pick(item);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      close();
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      setQuery((q) => q.slice(0, -1));
      setAt(0);
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      setQuery((q) => q + e.key);
      setAt(0);
    }
  };

  let index = -1;
  return (
    <div className="ivm" ref={root}>
      <button
        type="button"
        className={open ? 'jf-tb on' : 'jf-tb'}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={`${testid}-insert`}
        // A button takes focus on mousedown, which would move the cursor out of the prompt.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Braces size={14} aria-hidden /> Insert value
      </button>
      {open ? (
        <div
          ref={menu}
          className="ivm-menu"
          role="menu"
          tabIndex={-1}
          aria-label="Insert value"
          data-testid={`${testid}-menu`}
          onKeyDown={onKey}
        >
          {query !== '' ? (
            <div className="ivm-query" data-testid={`${testid}-query`}>
              {query}
            </div>
          ) : null}
          {shown.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <div className="ivm-head">{g.title}</div>
              {g.items.length === 0 ? <div className="ivm-none">None yet</div> : null}
              {g.items.map((item) => {
                index += 1;
                const active = index === current;
                return (
                  <div
                    key={item.name}
                    role="menuitem"
                    className={active ? 'ivm-item on' : 'ivm-item'}
                    data-active={active}
                    data-testid={`${testid}-item`}
                    data-name={item.name}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(item)}
                  >
                    <span className="ivm-label">{item.label}</span>
                    <code>{item.template}</code>
                    {item.sample ? <span className="ivm-sample">{item.sample}</span> : null}
                  </div>
                );
              })}
            </div>
          ))}
          {flat.length === 0 && query !== '' ? <div className="ivm-none">No match</div> : null}
          {skipOption ? (
            <div className="ivm-foot">
              <Toggle
                checked={skip}
                onChange={setSkip}
                label="Skip the line if it is empty"
                testid={`${testid}-skip`}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
