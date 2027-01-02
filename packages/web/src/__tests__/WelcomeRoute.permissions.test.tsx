// The permission step tells the truth about what new chats start in, and keeps what is picked.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS, PROVIDERS } from '@patch/wire';
import { WelcomeRoute } from '../routes/WelcomeRoute.js';
import { clearSharedAccounts, setSharedAccounts } from './presenceHelpers.js';

async function openPermissions(): Promise<void> {
  // No AI connected, as on a first run: the step is shown before one is.
  setSharedAccounts({ claude: [{ connected: false }], codex: [{ connected: false }] });
  render(
    <MemoryRouter>
      <WelcomeRoute />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByTestId('welcome-skip')); // providers
  await screen.findByTestId('welcome-permissions');
}

describe('setup permission step, with no AI connected', () => {
  const update = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    update.mockClear();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, permissionModes: {} },
      update,
    } as never);
  });

  afterEach(() => {
    cleanup();
    clearSharedAccounts();
  });

  it('shows the mode new chats really start in when nothing has been picked', async () => {
    await openPermissions();
    // A provider with no mode set starts in Auto, where it has one.
    expect(screen.getByTestId('welcome-mode-auto').className).toMatch(/checked/);
    expect(screen.getByTestId('welcome-mode-default').className).not.toMatch(/checked/);
    expect(update).not.toHaveBeenCalled();
  });

  it('saves Ask first for every provider when it is picked', async () => {
    await openPermissions();
    fireEvent.click(screen.getByTestId('welcome-mode-default'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith({
      permissionModes: Object.fromEntries(PROVIDERS.map((p) => [p.id, 'default'])),
    });
  });
});
