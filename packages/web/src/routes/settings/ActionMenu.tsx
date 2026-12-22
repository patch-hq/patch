// A button that opens a small panel of actions beside it. The panel floats
// over whatever is below rather than pushing it down, so the list never jumps;
// it closes on a choice, a click elsewhere, or Escape.

import type { JSX, ReactNode } from 'react';
import { MenuButton } from '../../components/MenuButton.js';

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
  return (
    <MenuButton
      className="set-acct-more"
      triggerProps={{ className: className, 'data-testid': testid, 'aria-label': ariaLabel }}
      popup="menu"
      align="end"
      popupClassName="set-acct-menu"
      popupTestId={`${testid}-open`}
      trigger={children}
    >
      {(close) =>
        items.map((it) => (
          <button
            key={it.testid}
            type="button"
            role="menuitem"
            className={`menu-item set-acct-menu-item${it.danger ? ' danger' : ''}`}
            data-testid={it.testid}
            onClick={() => {
              close();
              it.onSelect();
            }}
          >
            <span className="set-acct-menu-label">{it.label}</span>
            {it.detail ? <span className="set-acct-menu-detail">{it.detail}</span> : null}
          </button>
        ))
      }
    </MenuButton>
  );
}
