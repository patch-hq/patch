import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../../../api/rest.js';
import { useChatStore } from '../../../stores/chatStore.js';
import { AccessTab } from '../AccessTab.js';

function renderAccess(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AccessTab />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  act(() =>
    useChatStore.setState({
      chats: {
        c1: { chatId: 'c1', name: 'Christmas parcels', status: 'active', folder: '/home' },
        c2: { chatId: 'c2', name: 'Plumber reply', status: 'active', folder: '/home' },
      } as never,
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('chat access', () => {
  it('lists the chats allowed, and removes one', async () => {
    vi.spyOn(api, 'getWebhookAccess').mockResolvedValue({ mode: 'list', chatIds: ['c1'] });
    const put = vi.spyOn(api, 'putWebhookAccess').mockResolvedValue({ mode: 'list', chatIds: [] });
    renderAccess();
    expect(await screen.findByTestId('wh-allowed-chat')).toHaveTextContent('Christmas parcels');
    fireEvent.click(screen.getByTestId('wh-remove-c1'));
    await waitFor(() => expect(put).toHaveBeenCalledWith({ mode: 'list', chatIds: [] }));
  });

  it('allows another chat from the list of the rest', async () => {
    vi.spyOn(api, 'getWebhookAccess').mockResolvedValue({ mode: 'list', chatIds: ['c1'] });
    const put = vi
      .spyOn(api, 'putWebhookAccess')
      .mockResolvedValue({ mode: 'list', chatIds: ['c1', 'c2'] });
    renderAccess();
    const add = await screen.findByTestId('wh-allow-add');
    expect(add).not.toHaveTextContent('Christmas parcels');
    fireEvent.change(add, { target: { value: 'c2' } });
    await waitFor(() => expect(put).toHaveBeenCalledWith({ mode: 'list', chatIds: ['c1', 'c2'] }));
  });

  it('hides the list while any chat may subscribe', async () => {
    vi.spyOn(api, 'getWebhookAccess').mockResolvedValue({ mode: 'any', chatIds: [] });
    renderAccess();
    await screen.findByTestId('wh-access-mode');
    expect(screen.queryByTestId('wh-allowed')).toBeNull();
  });
});
