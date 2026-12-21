// Settings → Chats → Cleanup: the cleanupPeriodDays shared setting.
import { usePreferencesStore, requirePreferences } from '@patch/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SettingsPageFrame, spySave } from './helpers/settingsFrame.js';

const setDays = (d: number): void =>
  usePreferencesStore.setState({
    preferences: { ...requirePreferences(), cleanupPeriodDays: d },
  });

describe('Settings → Chats → Cleanup', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the period and writes only a whole number of at least 1', () => {
    const spy = spySave();
    setDays(30);
    render(<SettingsPageFrame pageId="chats" />);
    const input = screen.getByTestId('cleanup-period-days') as HTMLInputElement;
    expect(input.value).toBe('30');
    for (const v of ['2.5', 'x']) {
      fireEvent.change(input, { target: { value: v } });
      fireEvent.blur(input);
    }
    expect(spy).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '14' } });
    fireEvent.blur(input);
    expect(spy).toHaveBeenCalledWith({ cleanupPeriodDays: 14 });
  });

  it('Never writes 0, hides the days box, and turning it off restores a period', () => {
    const spy = spySave();
    setDays(30);
    const { unmount } = render(<SettingsPageFrame pageId="chats" />);
    fireEvent.click(screen.getByTestId('cleanup-period-days-on'));
    expect(spy).toHaveBeenCalledWith({ cleanupPeriodDays: 0 });
    unmount();
    setDays(0);
    render(<SettingsPageFrame pageId="chats" />);
    expect(screen.queryByTestId('cleanup-period-days')).toBeNull();
    expect(screen.getByTestId('cleanup-period-days-off')).toHaveTextContent('Never');
    fireEvent.click(screen.getByTestId('cleanup-period-days-on'));
    expect(spy).toHaveBeenLastCalledWith({ cleanupPeriodDays: 30 });
  });
});
