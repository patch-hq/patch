// Account → This device → Open Patch at login (spec/05 § Keep running): the
// switch shows what the OS holds and is absent where it cannot be used.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OpenAtLoginRow } from '../routes/settings/OpenAtLoginRow.js';

function renderRow(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <OpenAtLoginRow />
    </QueryClientProvider>,
  );
}

function withBridge(openAtLogin: unknown): void {
  (window as unknown as { patch?: unknown }).patch = { openAtLogin };
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { patch?: unknown }).patch;
});

describe('OpenAtLoginRow', () => {
  it('is absent in a browser', () => {
    renderRow();
    expect(screen.queryByTestId('open-at-login')).toBeNull();
  });

  it('is absent where the app cannot register itself', async () => {
    const get = vi.fn().mockResolvedValue({ available: false, enabled: false });
    withBridge({ get, set: vi.fn() });
    renderRow();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByTestId('open-at-login')).toBeNull();
  });

  it('shows what the OS holds, and turning it on asks the shell to', async () => {
    const set = vi.fn().mockResolvedValue({ available: true, enabled: true });
    withBridge({ get: async () => ({ available: true, enabled: false }), set });
    renderRow();
    const toggle = await screen.findByTestId('open-at-login');
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(set).toHaveBeenCalledWith(true);
    await waitFor(() => expect(screen.getByTestId('open-at-login')).toBeChecked());
  });
});
