import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { JSX } from 'react';
import { Modal } from '../components/Modal.js';
import { focusIsClaimed } from '../lib/focusClaim.js';

function Harness({
  onClose,
  onSubmit,
}: {
  onClose: (() => void) | null;
  onSubmit?: () => void;
}): JSX.Element {
  return (
    <Modal testId="m" label="Thing" onClose={onClose} {...(onSubmit ? { onSubmit } : {})}>
      <button type="button">first</button>
      <textarea aria-label="notes" />
      <button type="button">last</button>
    </Modal>
  );
}

describe('Modal', () => {
  it('is a labelled dialog that owns focus, so auto-focus leaves it alone', () => {
    render(<Harness onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Thing' })).toBe(screen.getByTestId('m'));
    expect(document.activeElement).toBe(screen.getByTestId('m'));
    expect(focusIsClaimed()).toBe(true);
  });

  it('closes on Escape and on the scrim', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('m-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('cannot be dismissed while onClose is null', () => {
    render(<Harness onClose={null} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('m-backdrop'));
    expect(screen.getByTestId('m')).toBeInTheDocument();
  });

  it('lets only the top dialog hear Escape', () => {
    const lower = vi.fn();
    const upper = vi.fn();
    render(
      <>
        <Harness onClose={lower} />
        <Harness onClose={upper} />
      </>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(upper).toHaveBeenCalledTimes(1);
    expect(lower).not.toHaveBeenCalled();
  });

  it('submits on Enter except from a button or a text area', () => {
    const onSubmit = vi.fn();
    render(<Harness onClose={() => {}} onSubmit={onSubmit} />);
    fireEvent.keyDown(screen.getByTestId('m'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByLabelText('notes'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByText('first'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab inside the card', () => {
    render(
      <Modal testId="m" label="Thing" onClose={() => {}}>
        <button type="button">first</button>
        <button type="button">last</button>
      </Modal>,
    );
    screen.getByText('last').focus();
    fireEvent.keyDown(screen.getByText('last'), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByText('first'));
    fireEvent.keyDown(screen.getByText('first'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText('last'));
  });

  it('hands focus back to what opened it', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { unmount } = render(<Harness onClose={() => {}} />);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
