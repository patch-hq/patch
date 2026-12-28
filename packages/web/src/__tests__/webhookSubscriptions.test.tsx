import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WebhookSubscriptionRow } from '@patch/wire/jobs';
import { api } from '../api/rest.js';
import { SubscribedRows } from '../chat/SubscribedRows.js';
import { TimelineEntry } from '../chat/timeline/TimelineEntry.js';

const SUB: WebhookSubscriptionRow = {
  id: 'j_sub',
  description: 'Delivery updates',
  filter: 'payload.app = "Royal Mail"',
  group: { id: 'g_p', name: 'Personal messages' },
  pending: false,
  chatId: 'c1',
};

function wrap(node: React.ReactNode): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

function serve(subscriptions: WebhookSubscriptionRow[] = [SUB]): void {
  vi.spyOn(api, 'listWebhookSubscriptions').mockResolvedValue({ subscriptions });
  vi.spyOn(api, 'listAddresses').mockResolvedValue({ addresses: [] });
  vi.spyOn(api, 'listWebhookGroups').mockResolvedValue({
    groups: [{ id: 'g_p', name: 'Personal messages', addresses: [], jobCount: 1, createdAt: 1 }],
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the Subscribed row', () => {
  it('names the group it listens on and the line the chat gave, and keeps the filter folded', async () => {
    serve();
    wrap(<SubscribedRows chatId="c1" />);
    expect(await screen.findByTestId('subscribed-target')).toHaveTextContent(
      'Personal messages webhooks',
    );
    expect(screen.getByTestId('subscribed-line')).toHaveTextContent('Delivery updates');
    expect(screen.queryByTestId('subscribed-filter-text')).toBeNull();
    fireEvent.click(screen.getByTestId('subscribed-filter'));
    expect(screen.getByTestId('subscribed-filter-text')).toHaveTextContent(
      'payload.app = "Royal Mail"',
    );
  });

  it('shows nothing in a chat with no subscription, or for another chat’s', async () => {
    serve([{ ...SUB, chatId: 'other' }]);
    wrap(<SubscribedRows chatId="c1" />);
    await waitFor(() => expect(api.listWebhookSubscriptions).toHaveBeenCalled());
    expect(screen.queryByTestId('subscribed')).toBeNull();
  });

  it('ends the subscription from its own button', async () => {
    serve();
    const del = vi.spyOn(api, 'unsubscribeWebhook').mockResolvedValue({ state: 'gone' });
    wrap(<SubscribedRows chatId="c1" />);
    fireEvent.click(await screen.findByTestId('subscribed-end'));
    await waitFor(() => expect(del).toHaveBeenCalledWith('j_sub'));
  });
});

describe('a delivered request', () => {
  const entry = {
    key: 'k',
    kind: 'message',
    role: 'user',
    content: 'Work on your own.',
    messageAt: Date.UTC(2026, 11, 12, 10, 42),
    line: {
      type: 'trigger',
      source: 'job',
      detail: 'Delivery updates',
      event: {
        payload: {
          from: '"Royal Mail" &lt;no@rm.com&gt;',
          subject: 'Out for delivery',
          app: 'Royal Mail',
        },
        webhook: { id: 'a', name: 'Phone' },
      },
      body: 'Work on your own.',
    },
  } as never;

  const props = { entry, chatId: 'c1', notes: [] };

  it('is the inbound row: Automatic, the subscription line, who and what about; fields when opened, JSON only on request', async () => {
    wrap(<TimelineEntry {...(props as unknown as ComponentProps<typeof TimelineEntry>)} />);
    expect(screen.getByTestId('inbound-name')).toHaveTextContent('Delivery updates');
    expect(screen.getByTestId('inbound-chip')).toHaveTextContent('Automatic');
    expect(screen.getByTestId('inbound-row')).toHaveTextContent('Royal Mail · Out for delivery');
    fireEvent.click(screen.getByTestId('inbound-toggle'));
    expect(screen.getByTestId('event-fields')).toHaveTextContent('"Royal Mail" <no@rm.com>');
    expect(screen.queryByTestId('inbound-payload')).toBeNull();
    fireEvent.click(screen.getByTestId('event-raw-toggle'));
    expect(screen.getByTestId('inbound-payload').textContent).toContain('"app": "Royal Mail"');
  });
});

it('an old chat’s request to subscribe is a plain line', () => {
  const line = {
    type: 'webhook_subscription',
    jobId: 'j_sub',
    name: 'delivery updates',
    target: 'Personal messages',
    targetKind: 'group',
  };
  const entry = { key: 'k', kind: 'line', line } as never;
  wrap(
    <TimelineEntry
      {...({ entry, chatId: 'c1' } as unknown as ComponentProps<typeof TimelineEntry>)}
    />,
  );
  expect(document.body).toHaveTextContent('subscribe to Personal messages');
  expect(screen.queryByRole('button', { name: /allow|deny/i })).toBeNull();
});
