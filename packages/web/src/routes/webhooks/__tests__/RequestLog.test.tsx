import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WebhookRequest } from '@patch/wire/jobs';
import { api, ApiError } from '../../../api/rest.js';
import { RequestLog } from '../RequestLog.js';

const req = (id: string, body: string, over: Partial<WebhookRequest> = {}): WebhookRequest => ({
  id,
  addressId: 'a_phone',
  addressName: 'Phone',
  at: Date.now(),
  outcome: 'accepted',
  method: 'POST',
  headers: {},
  body,
  bodyBytes: body.length,
  reached: [],
  ...over,
});

const ROYAL = req('r_1', '{"app":"Royal Mail","text":"Out for delivery"}', {
  reached: [{ jobId: 'j_1', name: 'Christmas parcels', status: 'sent' }],
});
const MONZO = req('r_2', '{"app":"Monzo"}');

function renderLog(of: { address: string } | { group: string } = { address: 'a_phone' }): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RequestLog of={of} />
    </QueryClientProvider>,
  );
}

let calls: Array<Record<string, unknown>>;
beforeEach(() => {
  calls = [];
  vi.spyOn(api, 'webhookRequests').mockImplementation(async (_of, q = {}) => {
    calls.push(q);
    if (q.filter === 'bad(')
      throw new ApiError(400, 'bad filter', { error: 'filter: unexpected token' });
    if (q.filter) return { requests: [ROYAL], total: 1 };
    return { requests: [ROYAL, MONZO], total: 2, ...(q.limit === 1 ? {} : {}) };
  });
  vi.spyOn(api, 'webhookRequest').mockResolvedValue(ROYAL);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the log', () => {
  it('lists the requests with the payload on one line and what each woke', async () => {
    renderLog();
    const rows = await screen.findAllByTestId('wh-request-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('{"app":"Royal Mail","text":"Out for delivery"}');
    expect(rows[0]).toHaveTextContent('Christmas parcels');
  });

  it('opens a request to its whole JSON with a copy button and what it woke', async () => {
    renderLog();
    fireEvent.click((await screen.findAllByTestId('wh-request-row'))[0]!);
    const json = await screen.findByTestId('wh-request-json');
    expect(json.textContent).toContain('"app": "Royal Mail"');
    expect(screen.getByTestId('wh-request-copy')).toHaveAttribute('title', 'Copy request');
    expect(screen.getByTestId('wh-request-detail')).toHaveTextContent('Woke');
    expect(
      within(screen.getByTestId('wh-request-detail')).getByTestId('wh-reached'),
    ).toHaveTextContent('Christmas parcels');
  });

  it('names the sender on each row of a group’s log', async () => {
    renderLog({ group: 'g_p' });
    expect((await screen.findAllByTestId('wh-request-row'))[0]).toHaveTextContent('Phone');
  });
});

describe('the filter', () => {
  it('narrows the log by itself as you type, and says how many of the log match', async () => {
    renderLog();
    await screen.findAllByTestId('wh-request-row');
    fireEvent.change(screen.getByTestId('wh-filter'), {
      target: { value: 'payload.app = "Royal Mail"' },
    });
    await waitFor(() => expect(screen.getAllByTestId('wh-request-row')).toHaveLength(1));
    expect(screen.getByTestId('wh-filter-count')).toHaveTextContent('1 of 2');
    expect(calls.some((c) => c.filter === 'payload.app = "Royal Mail"')).toBe(true);
  });

  it('says why a filter does not parse, instead of showing an empty log', async () => {
    renderLog();
    await screen.findAllByTestId('wh-request-row');
    fireEvent.change(screen.getByTestId('wh-filter'), { target: { value: 'bad(' } });
    expect(await screen.findByTestId('wh-filter-error')).toHaveTextContent('unexpected token');
  });
});
