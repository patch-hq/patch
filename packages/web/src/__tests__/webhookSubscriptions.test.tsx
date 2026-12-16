import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Job } from '@patch/wire/jobs';
import { api } from '../api/rest.js';
import { SubscribedRows } from '../chat/SubscribedRows.js';
import { TimelineEntry } from '../chat/timeline/TimelineEntry.js';
import { WebhookSubscriptionCard } from '../chat/timeline/WebhookSubscriptionCard.js';

const SUB = {
  id: 'j_sub',
  name: 'Delivery updates',
  enabled: true,
  trigger: { type: 'webhook', group: 'g_p' },
  filter: 'payload.app = "Royal Mail"',
  action: { type: 'message', chatId: 'c1', prompt: 'Delivery updates', includePayload: true },
  ownerChatId: 'c1',
  subscription: true,
  createdAt: 1,
  updatedAt: 1,
} as unknown as Job;

function wrap(node: React.ReactNode): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

function serve(jobs: Job[] = [SUB]): void {
  vi.spyOn(api, 'listJobs').mockResolvedValue({ jobs });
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
    serve([{ ...SUB, ownerChatId: 'other' } as Job]);
    wrap(<SubscribedRows chatId="c1" />);
    await waitFor(() => expect(api.listJobs).toHaveBeenCalled());
    expect(screen.queryByTestId('subscribed')).toBeNull();
  });

  it('ends the subscription from its own button', async () => {
    serve();
    const del = vi.spyOn(api, 'deleteJob').mockResolvedValue({});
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

describe('the Allow card', () => {
  const line = {
    type: 'webhook_subscription',
    jobId: 'j_sub',
    name: 'delivery updates',
    target: 'Personal messages',
    targetKind: 'group',
  } as const;

  it('asks in one sentence and answers Allow through the server', async () => {
    const get = vi
      .spyOn(api, 'webhookSubscription')
      .mockResolvedValue({ state: 'pending', chatId: 'c1' });
    const answer = vi
      .spyOn(api, 'answerWebhookSubscription')
      .mockResolvedValue({ state: 'allowed' });
    wrap(<WebhookSubscriptionCard line={line} />);
    const card = await screen.findByTestId('webhook-subscription-card');
    expect(card).toHaveTextContent(
      'Subscribe to the Personal messages webhooks for delivery updates?',
    );
    await screen.findByTestId('webhook-subscription-allow');
    get.mockResolvedValue({ state: 'allowed' });
    fireEvent.click(screen.getByTestId('webhook-subscription-allow'));
    await waitFor(() => expect(answer).toHaveBeenCalledWith('j_sub', 'allow'));
    expect(await screen.findByTestId('webhook-subscription-result')).toHaveTextContent('Allowed');
    expect(screen.queryByTestId('webhook-subscription-allow')).toBeNull();
  });

  it('answers Deny', async () => {
    vi.spyOn(api, 'webhookSubscription').mockResolvedValue({ state: 'pending', chatId: 'c1' });
    const answer = vi.spyOn(api, 'answerWebhookSubscription').mockResolvedValue({ state: 'gone' });
    wrap(<WebhookSubscriptionCard line={line} />);
    fireEvent.click(await screen.findByTestId('webhook-subscription-deny'));
    await waitFor(() => expect(answer).toHaveBeenCalledWith('j_sub', 'deny'));
  });

  it('draws again after a reload as what was answered, with no buttons', async () => {
    vi.spyOn(api, 'webhookSubscription').mockResolvedValue({ state: 'gone' });
    wrap(<WebhookSubscriptionCard line={line} />);
    expect(await screen.findByTestId('webhook-subscription-result')).toHaveTextContent('Denied');
    expect(screen.queryByTestId('webhook-subscription-allow')).toBeNull();
  });
});
