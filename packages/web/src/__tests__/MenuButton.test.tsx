import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { MenuButton } from '../components/MenuButton.js';

function Harness(): JSX.Element {
  return (
    <MenuButton
      triggerClassName="t"
      triggerTestId="trigger"
      popup="menu"
      popupClassName="menu"
      popupTestId="panel"
      trigger="Open"
    >
      {(close) => (
        <button type="button" role="menuitem" onClick={close}>
          row
        </button>
      )}
    </MenuButton>
  );
}

describe('MenuButton', () => {
  it('opens on the trigger and says so to assistive tech', () => {
    render(<Harness />);
    const trigger = screen.getByTestId('trigger');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBe(screen.getByTestId('panel'));
  });

  it('closes on a row, a press outside, and Escape', () => {
    render(<Harness />);
    const open = (): void => {
      fireEvent.click(screen.getByTestId('trigger'));
      expect(screen.queryByTestId('panel')).not.toBeNull();
    };
    open();
    fireEvent.click(screen.getByText('row'));
    expect(screen.queryByTestId('panel')).toBeNull();
    open();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('panel')).toBeNull();
    open();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('panel')).toBeNull();
  });
});
