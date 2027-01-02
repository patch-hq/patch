import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { AccessScreensRows } from '../routes/settings/AccessRows.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const show = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AccessScreensRows />
    </QueryClientProvider>,
  );

it('says so when no computer has screen control', async () => {
  vi.spyOn(api, 'computerUse').mockResolvedValue({ hosts: [{ hostId: 'h', name: 'Server' }] });
  show();
  expect(await screen.findByText('No computer has screen control')).toBeInTheDocument();
});

it('says why a computer, or all of them, could not be checked', async () => {
  vi.spyOn(api, 'computerUse').mockResolvedValueOnce({
    hosts: [{ hostId: 'h', name: 'Server', error: 'It did not answer' }],
  });
  show();
  expect(await screen.findByText('It did not answer')).toBeInTheDocument();
  cleanup();
  vi.spyOn(api, 'computerUse').mockRejectedValue(new Error('Server is down'));
  show();
  expect(await screen.findByText(/Server is down/)).toBeInTheDocument();
});
