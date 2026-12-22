// A file listing that cannot be read shows in place, never as a toast, whether or not the host is away.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { useChatStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { FilesPage } from '../components/FilesPage.js';

describe('FilesPage while the host is away', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({ errors: [] } as never);
  });
  it.each([
    ['away', { state: 'host_offline', away: 'offline', awaySince: 1, hostName: 'Mac' }, 0],
    ['online', { state: 'idle' }, 0],
  ])('host %s -> %i error toasts', async (_n, chatStatus, toasts) => {
    vi.spyOn(api, 'listFilesRecursive').mockRejectedValue(new Error('daemon_timeout'));
    const pushError = vi.fn();
    useUiStore.setState({ pushError } as never);
    useChatStore.setState({ chats: { c1: { chatStatus } } } as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <FilesPage chatId="c1" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(api.listFilesRecursive).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 100));
    expect(pushError).toHaveBeenCalledTimes(toasts);
  });
});
