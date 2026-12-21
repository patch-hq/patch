import { usePreferencesStore, api } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsGate } from '../components/SettingsGate.js';

const read = vi.spyOn(api, 'settings');

beforeEach(() => {
  usePreferencesStore.getState().forget();
  read.mockReset();
});
afterEach(() => usePreferencesStore.getState().forget());

const answer = {
  devices: [],
  push: { tokenCount: 0 },
  preferences: DEFAULT_SHARED_SETTINGS,
} as never;

describe('SettingsGate', () => {
  it('holds the app back until the first answer, and says why when there is none', async () => {
    read.mockRejectedValueOnce(new Error('offline'));
    render(<SettingsGate>app</SettingsGate>);
    await waitFor(() => expect(screen.getByTestId('settings-error')).toHaveTextContent('offline'));
    expect(screen.queryByText('app')).toBeNull();

    read.mockResolvedValueOnce(answer);
    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('app')).toBeInTheDocument());
  });

  it('lets the app through on kept settings while the refresh fails', async () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    read.mockRejectedValueOnce(new Error('offline'));
    render(<SettingsGate>app</SettingsGate>);
    expect(screen.getByText('app')).toBeInTheDocument();
    await waitFor(() => expect(usePreferencesStore.getState().error).toBe('offline'));
    expect(screen.getByText('app')).toBeInTheDocument();
  });
});
