import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { ShortcutCheatSheet } from '../components/ShortcutCheatSheet.js';
import { useUiStore } from '../stores/uiStore.js';

afterEach(() => {
  cleanup();
  useUiStore.getState().setCheatSheetOpen(false);
});

describe('ShortcutCheatSheet', () => {
  it('renders nothing when closed', () => {
    useUiStore.getState().setCheatSheetOpen(false);
    const { container } = render(<ShortcutCheatSheet />);
    expect(container.firstChild).toBeNull();
  });

  it('closes on Escape', () => {
    useUiStore.getState().setCheatSheetOpen(true);
    render(<ShortcutCheatSheet />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useUiStore.getState().cheatSheetOpen).toBe(false);
  });

  it('closes when the backdrop is clicked', () => {
    useUiStore.getState().setCheatSheetOpen(true);
    render(<ShortcutCheatSheet />);
    fireEvent.click(screen.getByTestId('cheat-sheet-backdrop'));
    expect(useUiStore.getState().cheatSheetOpen).toBe(false);
  });

  it('closes when the close button is clicked', () => {
    useUiStore.getState().setCheatSheetOpen(true);
    render(<ShortcutCheatSheet />);
    fireEvent.click(screen.getByLabelText('close'));
    expect(useUiStore.getState().cheatSheetOpen).toBe(false);
  });
});
