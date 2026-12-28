// The notifications permission is asked on its own step, not at launch.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { WelcomeRoute, welcomeSlots } from '../routes/WelcomeRoute.js';
import { clearSharedAccounts, setSharedAccounts } from './presenceHelpers.js';

describe('setup notifications step', () => {
  afterEach(() => {
    cleanup();
    clearSharedAccounts();
    delete (window as unknown as { patch?: unknown }).patch;
  });

  it('asks only when the person presses the button', async () => {
    const ask = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { patch: unknown }).patch = { askNotifications: ask };
    // No AI connected: the model step is left out, so the page goes straight on.
    setSharedAccounts({ claude: [{ connected: false }], codex: [{ connected: false }] });
    render(
      <MemoryRouter>
        <WelcomeRoute />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByTestId('welcome-skip')); // providers
    await waitFor(() =>
      expect((screen.getByTestId('welcome-next') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('welcome-next')); // permissions
    await screen.findByTestId('welcome-notifications');
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('welcome-next'));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    // Once asked, the step reads Set up.
    await screen.findByTestId('welcome-notifications-done');
    expect(screen.queryByTestId('welcome-phone')).toBeNull();
    fireEvent.click(screen.getByTestId('welcome-next'));
    await screen.findByTestId('welcome-phone');
  });

  it('going back to the step after asking shows it done, and does not ask again', async () => {
    let asked = false;
    const ask = vi.fn().mockImplementation(() => {
      asked = true;
      return Promise.resolve();
    });
    (window as unknown as { patch: unknown }).patch = {
      askNotifications: ask,
      notificationsAsked: () => Promise.resolve(asked),
    };
    setSharedAccounts({ claude: [{ connected: false }], codex: [{ connected: false }] });
    render(
      <MemoryRouter>
        <WelcomeRoute />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByTestId('welcome-skip')); // providers
    await waitFor(() =>
      expect((screen.getByTestId('welcome-next') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('welcome-next')); // permissions
    await screen.findByTestId('welcome-notifications');
    fireEvent.click(screen.getByTestId('welcome-next')); // Turn on notifications
    await screen.findByTestId('welcome-notifications-done');
    fireEvent.click(screen.getByTestId('welcome-next')); // Continue
    await screen.findByTestId('welcome-phone');
    fireEvent.click(screen.getByTestId('welcome-back'));
    // Back on the step: done, Continue offered, no second ask.
    await screen.findByTestId('welcome-notifications-done');
    expect(screen.getByTestId('welcome-next')).toHaveTextContent('Continue');
    expect(screen.queryByTestId('welcome-skip')).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('has no such step where the shell cannot ask', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    render(
      <MemoryRouter>
        <WelcomeRoute />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/^Step 1 of 4$/)).toBeTruthy();
  });
});

function stepCount(): number {
  const label = screen.getByLabelText(/^Step 1 of /).getAttribute('aria-label') ?? '';
  return Number(/of (\d+)/.exec(label)?.[1]);
}

describe('setup with and without an AI', () => {
  afterEach(() => {
    cleanup();
    clearSharedAccounts();
  });

  it('keeps the same step count whether or not an AI is connected', () => {
    setSharedAccounts({ claude: [{ connected: false }], codex: [{ connected: false }] });
    render(
      <MemoryRouter>
        <WelcomeRoute />
      </MemoryRouter>,
    );
    const without = stepCount();
    cleanup();
    setSharedAccounts({ claude: [{ connected: true }] });
    render(
      <MemoryRouter>
        <WelcomeRoute />
      </MemoryRouter>,
    );
    expect(stepCount()).toBe(without);
  });
});

describe('welcomeSlots', () => {
  it('lists the app steps in order, with the ones this computer can have', () => {
    expect(welcomeSlots({ local: false, canAskNotifications: false })).toEqual([
      'providers',
      'permissions',
      'model',
      'phone',
    ]);
    expect(welcomeSlots({ local: true, canAskNotifications: true })).toEqual([
      'machines',
      'providers',
      'permissions',
      'model',
      'notifications',
      'phone',
    ]);
  });
});
