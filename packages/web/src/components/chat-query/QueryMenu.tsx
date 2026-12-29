// A toolbar button with a pop-up under it, dismissed by a click off it or Esc
// (spec/14 § Dismissing pop-ups). The one owner of that for the view's menus.
import type { JSX, ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { MenuButton } from '../MenuButton.js';

export function QueryMenu({
  label,
  testId,
  active = false,
  align,
  children,
}: {
  label: string;
  testId: string;
  /** Drawn as in use, e.g. a filter is set. */
  active?: boolean;
  /** Which edge of the button the pop-up lines up with. */
  align?: 'start' | 'end';
  children: (close: () => void) => ReactNode;
}): JSX.Element {
  return (
    <MenuButton
      className="cq-menu"
      triggerProps={{
        className: `chip${active ? ' selected' : ''}`,
        'data-testid': `${testId}-trigger`,
      }}
      popup="dialog"
      align={align}
      popupClassName="cq-popup"
      popupTestId={`${testId}-popup`}
      trigger={
        <>
          {label}
          <ChevronDown size={14} aria-hidden />
        </>
      }
    >
      {children}
    </MenuButton>
  );
}
