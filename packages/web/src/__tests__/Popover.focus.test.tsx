import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { StrictMode, useRef, useState, type JSX } from 'react';
import { Popover } from '../components/Popover.js';

function Harness(): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref}>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)} />
      <input data-testid="elsewhere" />
      {open ? (
        <Popover anchorRef={ref} onClose={() => setOpen(false)}>
          <input data-testid="search" autoFocus />
        </Popover>
      ) : null}
    </div>
  );
}

afterEach(cleanup);

describe('Popover focus', () => {
  function open(): void {
    render(<Harness />, { wrapper: StrictMode });
    screen.getByTestId('trigger').focus();
    fireEvent.click(screen.getByTestId('trigger'));
    expect(document.activeElement).toBe(screen.getByTestId('search'));
  }

  it('goes back to what opened it on Escape', () => {
    open();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByTestId('search')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('trigger'));
  });

  it('is left alone when it has already moved elsewhere', () => {
    open();
    screen.getByTestId('elsewhere').focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByTestId('elsewhere'));
  });
});
