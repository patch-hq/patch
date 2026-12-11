// A button that opens a small panel of actions beside it. The panel floats
// over whatever is below rather than pushing it down, so the list never jumps;
// it closes on a choice, a click elsewhere, or Escape.

import type { JSX, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  /** One line under the label saying what the action does, where the label alone does not. */
  detail?: string;
  onSelect: () => void;
  testid: string;
  danger?: boolean;
}

export function ActionMenu({
  items,
  testid,
  ariaLabel,
  className,
  children,
}: {
  items: MenuItem[];
  testid: string;
  ariaLabel?: string;
  className: string;
  children: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className="set-acct-more" ref={wrap}>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid={testid}
        onClick={() => setOpen((v) => !v)}
      >
        {children}
      </button>
      {open ? (
        <div className="menu set-acct-menu" role="menu" data-testid={`${testid}-open`}>
          {items.map((it) => (
            <button
              key={it.testid}
              type="button"
              role="menuitem"
              className={`menu-item set-acct-menu-item${it.danger ? ' danger' : ''}`}
              data-testid={it.testid}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              <span className="set-acct-menu-label">{it.label}</span>
              {it.detail ? <span className="set-acct-menu-detail">{it.detail}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
