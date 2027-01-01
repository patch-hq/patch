import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';
import { SettingsTab } from '../SettingsTab.js';
import { BEARER_CHECK } from '../model.js';

const address = (over: Partial<WebhookAddressView> = {}): WebhookAddressView => ({
  id: 'a_phone',
  name: 'Phone',
  check: BEARER_CHECK,
  secret: 'sekret-value',
  createdAt: 1,
  updatedAt: 1,
  jobCount: 0,
  ...over,
});

function renderSettings(a: WebhookAddressView): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SettingsTab address={a} />
    </QueryClientProvider>,
  );
}

beforeEach(() => void 0);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the secret', () => {
  it('is masked until shown', () => {
    renderSettings(address());
    expect(screen.getByTestId('wh-secret')).toHaveValue('•'.repeat(24));
    fireEvent.click(screen.getByTestId('wh-secret-show'));
    expect(screen.getByTestId('wh-secret')).toHaveValue('sekret-value');
  });

  it('has no secret field at all for an address with no check', () => {
    renderSettings(address({ check: { type: 'none' }, secret: undefined }));
    expect(screen.queryByTestId('wh-secret')).toBeNull();
  });

  it('rotates, keeping the old one for the time chosen', async () => {
    const rotate = vi
      .spyOn(api, 'rotateSecret')
      .mockResolvedValue({ address: address(), secret: 'next' });
    renderSettings(address());
    fireEvent.click(screen.getByTestId('wh-rotate'));
    expect(screen.getByTestId('wh-rotate-panel')).toHaveTextContent(
      'Keep the old secret working for',
    );
    expect(screen.getByTestId('wh-rotate-keep')).toHaveValue('24h');
    fireEvent.change(screen.getByTestId('wh-rotate-keep'), { target: { value: '7d' } });
    fireEvent.click(screen.getByTestId('wh-rotate-go'));
    await waitFor(() => expect(rotate).toHaveBeenCalledWith('a_phone', '7d'));
  });

  it('says until when the previous secret is accepted, and can end it now', async () => {
    const end = vi.spyOn(api, 'endPreviousSecret').mockResolvedValue({});
    // This year's: a date in another year is shown with its year.
    const until = new Date(new Date().getFullYear(), 11, 13, 10, 42).getTime();
    renderSettings(address({ previousSecret: { secret: 'old', until } }));
    expect(screen.getByTestId('wh-old-secret')).toHaveTextContent(
      'Previous secret still accepted until 13 Dec 10:42',
    );
    fireEvent.click(screen.getByTestId('wh-end-old'));
    await waitFor(() => expect(end).toHaveBeenCalledWith('a_phone'));
  });
});

describe('the sender', () => {
  it('saves only once it changes, with the new check', async () => {
    const patch = vi.spyOn(api, 'patchAddress').mockResolvedValue(address());
    renderSettings(address());
    expect(screen.getByTestId('wh-save')).toBeDisabled();
    fireEvent.change(screen.getByTestId('wh-sender'), { target: { value: 'github' } });
    fireEvent.click(screen.getByTestId('wh-save'));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        'a_phone',
        expect.objectContaining({
          preset: 'github',
          check: expect.objectContaining({ type: 'signature' }),
        }),
      ),
    );
  });
});
